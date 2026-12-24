// ===== Task endpoints =====
// A task can be a "task" or a "bug". A task can also have child items inside it:
// subtasks or bugs, each with its own key, status and assignee.
import { Router } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import db from '../db.js'
import { UPLOAD_DIR } from './attachments.js'
import { isProjectMember, canDeleteTask, canRemoveAttachment } from './permissions.js'
import { logActivity, logTaskChanges } from './activity.js'

const router = Router()

// The only statuses allowed (same as the database rule)
const STATUSES = ['todo', 'in_progress', 'in_review', 'done']

// Types a person can choose for a main task
const TASK_TYPES = ['task', 'bug']

// Types a person can choose for an item inside a main task
const CHILD_TYPES = ['subtask', 'bug']

const MAX_SUBTASK_TITLE = 200

// Shared query: task details + project prefix + assignee + creator + counts + labels
const TASK_SELECT = `
  SELECT
    t.id,
    t.project_id   AS projectId,
    p.prefix       AS projectPrefix,
    t.number,
    t.type,
    t.parent_id    AS parentId,
    pt.number      AS parentNumber,
    pt.title       AS parentTitle,
    t.title,
    t.description,
    t.status,
    t.due_date     AS dueDate,
    t.assignee_id  AS assigneeId,
    m.name         AS assigneeName,
    t.created_by   AS createdBy,
    cr.name        AS createdByName,
    t.created_at   AS createdAt,
    t.updated_at   AS updatedAt,
    (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id) AS attachmentCount,
    (SELECT COUNT(*) FROM tasks s WHERE s.parent_id = t.id) AS subtaskTotal,
    (SELECT COUNT(*) FROM tasks s WHERE s.parent_id = t.id AND s.status = 'done') AS subtaskDone,
    (SELECT json_group_array(json_object('id', l.id, 'name', l.name, 'color', l.color))
       FROM task_labels tl JOIN labels l ON l.id = tl.label_id
       WHERE tl.task_id = t.id) AS labelsJson
  FROM tasks t
  JOIN projects p ON p.id = t.project_id
  LEFT JOIN team_members m ON m.id = t.assignee_id
  LEFT JOIN team_members cr ON cr.id = t.created_by
  LEFT JOIN tasks pt ON pt.id = t.parent_id
`

// Find one task by id (undefined if not found)
function findTask(id) {
  return db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id)
}

// Prepare a task for the app:
// - "labels": a list like [{ id, name, color }], sorted by name
// - "canDelete": whether the app should show "Delete"
function withPermissions(task, userId) {
  const { labelsJson, ...rest } = task
  const labels = JSON.parse(labelsJson ?? '[]').sort((a, b) => a.name.localeCompare(b.name))
  return { ...rest, labels, canDelete: canDeleteTask(task, userId) }
}

// Take the next number for a project (TM-1, TM-2, …). Subtasks use it too.
function takeNextNumber(projectId) {
  db.prepare('UPDATE projects SET last_task_number = last_task_number + 1 WHERE id = ?')
    .run(projectId)
  return db.prepare('SELECT last_task_number FROM projects WHERE id = ?').get(projectId)
    .last_task_number
}

// Read an assignee id: null (nobody) or a member of the project. Returns { assigneeId } or { error }
function readAssignee(raw, projectId) {
  const assigneeId = raw === undefined || raw === null || raw === '' ? null : Number(raw)
  if (assigneeId === null) return { assigneeId }
  if (!Number.isInteger(assigneeId)) {
    return { error: 'Assignee must be a team member id.' }
  }
  if (!isProjectMember(projectId, assigneeId)) {
    return { error: 'The selected person is not a member of this project.' }
  }
  return { assigneeId }
}

// Read a due date. Main tasks must have one; subtasks and bugs inside a task may leave it empty.
// Returns { dueDate } or { error }
function readDueDate(raw, required) {
  const dueDate = String(raw ?? '').trim()
  if (dueDate === '' && !required) return { dueDate }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return { error: 'Due date is required (format YYYY-MM-DD).' }
  }
  return { dueDate }
}

// Read and check task data sent by the user.
// isChild = true for a subtask or bug inside a main task.
function readTaskInput(body, projectId, isChild = false) {
  const title = String(body?.title ?? '').trim()
  const description = String(body?.description ?? '').trim()
  const allowedTypes = isChild ? CHILD_TYPES : TASK_TYPES
  const type = body?.type === undefined ? allowedTypes[0] : String(body.type)

  if (title === '') {
    return { error: 'Title is required.' }
  }
  if (!allowedTypes.includes(type)) {
    return { error: isChild ? 'Type must be Subtask or Bug.' : 'Type must be Task or Bug.' }
  }

  const due = readDueDate(body?.dueDate, !isChild)
  if (due.error) {
    return { error: due.error }
  }

  const assignee = readAssignee(body?.assigneeId, projectId)
  if (assignee.error) {
    return { error: assignee.error }
  }

  return { title, description, dueDate: due.dueDate, type, assigneeId: assignee.assigneeId }
}

// ----- GET /api/tasks : list main tasks (filter by ?projectId= and/or ?status=) -----
// Items inside a task (subtasks and their bugs) are not listed here; they appear inside it.
router.get('/', (req, res) => {
  const { projectId, status } = req.query
  const conditions = ['t.parent_id IS NULL']
  const params = []

  if (projectId) {
    conditions.push('t.project_id = ?')
    params.push(projectId)
  }
  if (status) {
    if (!STATUSES.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${STATUSES.join(', ')}` })
    }
    conditions.push('t.status = ?')
    params.push(status)
  }

  const where = `WHERE ${conditions.join(' AND ')}`
  const tasks = db.prepare(`${TASK_SELECT} ${where} ORDER BY t.due_date`).all(...params)
  res.json(tasks.map((task) => withPermissions(task, req.user.id)))
})

// ----- GET /api/tasks/:id : one task with its attachments and subtasks -----
router.get('/:id', (req, res) => {
  const task = findTask(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const attachments = db
    .prepare(`
      SELECT a.id,
             a.original_name AS originalName,
             a.mime_type     AS mimeType,
             a.size,
             a.uploaded_at   AS uploadedAt,
             a.uploaded_by   AS uploadedBy,
             u.name          AS uploadedByName
      FROM attachments a
      LEFT JOIN team_members u ON u.id = a.uploaded_by
      WHERE a.task_id = ?
      ORDER BY a.uploaded_at
    `)
    .all(task.id)
    .map((file) => ({
      ...file,
      canRemove: canRemoveAttachment(file.uploadedBy, task, req.user.id),
    }))

  const subtasks = db
    .prepare(`${TASK_SELECT} WHERE t.parent_id = ? ORDER BY t.number`)
    .all(task.id)
    .map((subtask) => withPermissions(subtask, req.user.id))

  res.json({ ...withPermissions(task, req.user.id), attachments, subtasks })
})

// ----- POST /api/tasks : create a main task (Task or Bug) inside a project -----
router.post('/', (req, res) => {
  // 1. The project must exist
  const projectId = Number(req.body?.projectId)
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)
  if (!project) {
    return res.status(400).json({ error: 'Please choose a project.' })
  }

  // 2. Check the task details
  const input = readTaskInput(req.body, projectId)
  if (input.error) {
    return res.status(400).json({ error: input.error })
  }

  // 3. New tasks start in "To Do" unless another valid status is given
  const status = req.body?.status ?? 'todo'
  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${STATUSES.join(', ')}` })
  }

  // 4. Save the task with the next number for this project
  const result = db
    .prepare(`
      INSERT INTO tasks
        (project_id, number, type, title, description, due_date, assignee_id, status, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      projectId,
      takeNextNumber(projectId),
      input.type,
      input.title,
      input.description,
      input.dueDate,
      input.assigneeId,
      status,
      req.user.id // the logged-in person is the creator
    )

  logActivity(result.lastInsertRowid, req.user.id, 'created', { type: input.type })

  res.status(201).json(withPermissions(findTask(result.lastInsertRowid), req.user.id))
})

// ----- POST /api/tasks/:id/subtasks : add a subtask or bug inside a main task -----
router.post('/:id/subtasks', (req, res) => {
  const parent = findTask(req.params.id)
  if (!parent) {
    return res.status(404).json({ error: 'Task not found.' })
  }
  if (parent.parentId !== null) {
    return res.status(400).json({ error: 'An item inside a task cannot have its own items.' })
  }

  const title = String(req.body?.title ?? '').trim()
  if (title === '') {
    return res.status(400).json({ error: 'Please enter a title.' })
  }
  if (title.length > MAX_SUBTASK_TITLE) {
    return res
      .status(400)
      .json({ error: `A title can be at most ${MAX_SUBTASK_TITLE} characters.` })
  }

  const type = req.body?.type === undefined ? 'subtask' : String(req.body.type)
  if (!CHILD_TYPES.includes(type)) {
    return res.status(400).json({ error: 'Type must be Subtask or Bug.' })
  }

  const assignee = readAssignee(req.body?.assigneeId, parent.projectId)
  if (assignee.error) {
    return res.status(400).json({ error: assignee.error })
  }

  // The due date is optional for items inside a task (empty text = no due date)
  const due = readDueDate(req.body?.dueDate, false)
  if (due.error) {
    return res.status(400).json({ error: due.error })
  }

  const result = db
    .prepare(`
      INSERT INTO tasks
        (project_id, number, type, parent_id, title, due_date, assignee_id, status, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?)
    `)
    .run(
      parent.projectId,
      takeNextNumber(parent.projectId),
      type,
      parent.id,
      title,
      due.dueDate,
      assignee.assigneeId,
      req.user.id
    )

  // History: on the new item ("created") and on the main task ("added subtask THI-9")
  const created = findTask(result.lastInsertRowid)
  logActivity(created.id, req.user.id, 'created', { type })
  logActivity(parent.id, req.user.id, 'child_added', {
    key: `${created.projectPrefix}-${created.number}`,
    title: created.title,
    type,
  })

  res.status(201).json(withPermissions(created, req.user.id))
})

// ----- PUT /api/tasks/:id : update a task, subtask or bug (title, description, type, due date, assignee) -----
router.put('/:id', (req, res) => {
  const task = findTask(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const isChild = task.parentId !== null
  const input = readTaskInput({ type: task.type, ...req.body }, task.projectId, isChild)
  if (input.error) {
    return res.status(400).json({ error: input.error })
  }

  db.prepare(`
    UPDATE tasks
    SET title = ?, description = ?, type = ?, due_date = ?, assignee_id = ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(input.title, input.description, input.type, input.dueDate, input.assigneeId, task.id)

  const updated = findTask(task.id)
  logTaskChanges(task, updated, req.user.id)

  res.json(withPermissions(updated, req.user.id))
})

// ----- PATCH /api/tasks/:id : change only the title and/or assignee (used for items inside a task) -----
router.patch('/:id', (req, res) => {
  const task = findTask(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  let title = task.title
  if (req.body?.title !== undefined) {
    title = String(req.body.title).trim()
    if (title === '') {
      return res.status(400).json({ error: 'The title cannot be empty.' })
    }
  }

  let assigneeId = task.assigneeId
  if (req.body?.assigneeId !== undefined) {
    const assignee = readAssignee(req.body.assigneeId, task.projectId)
    if (assignee.error) {
      return res.status(400).json({ error: assignee.error })
    }
    assigneeId = assignee.assigneeId
  }

  db.prepare(
    "UPDATE tasks SET title = ?, assignee_id = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(title, assigneeId, task.id)

  const updated = findTask(task.id)
  logTaskChanges(task, updated, req.user.id)

  res.json(withPermissions(updated, req.user.id))
})

// ----- PATCH /api/tasks/:id/status : change only the status -----
router.patch('/:id/status', (req, res) => {
  const status = req.body?.status
  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${STATUSES.join(', ')}` })
  }

  const task = findTask(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  db.prepare(`UPDATE tasks SET status = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(status, task.id)

  if (task.status !== status) {
    logActivity(task.id, req.user.id, 'status', { from: task.status, to: status })
  }

  res.json(withPermissions(findTask(task.id), req.user.id))
})

// ----- DELETE /api/tasks/:id : delete a task (and its subtasks and files) -----
// Only the person who created the task may delete it.
router.delete('/:id', (req, res) => {
  const task = findTask(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }
  if (!canDeleteTask(task, req.user.id)) {
    return res
      .status(403)
      .json({ error: 'Only the person who created this task can delete it.' })
  }

  // Files of this task and of its subtasks
  const files = db
    .prepare(`
      SELECT stored_name FROM attachments
      WHERE task_id = ? OR task_id IN (SELECT id FROM tasks WHERE parent_id = ?)
    `)
    .all(task.id, task.id)

  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id) // subtasks are deleted with it

  // History on the main task: "removed subtask THI-9"
  if (task.parentId !== null) {
    logActivity(task.parentId, req.user.id, 'child_removed', {
      key: `${task.projectPrefix}-${task.number}`,
      title: task.title,
      type: task.type,
    })
  }

  for (const file of files) {
    fs.rmSync(path.join(UPLOAD_DIR, file.stored_name), { force: true })
  }

  res.status(204).end()
})

export default router