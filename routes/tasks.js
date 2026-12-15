// ===== Task endpoints =====
import { Router } from 'express'
import fs from 'node:fs'
import path from 'node:path'
import db from '../db.js'
import { UPLOAD_DIR } from './attachments.js'
import { isProjectMember, canDeleteTask, canRemoveAttachment } from './permissions.js'

const router = Router()

// The only statuses allowed (same as the database rule)
const STATUSES = ['todo', 'in_progress', 'in_review', 'done']

// Shared query: task details + project prefix + assignee + creator + attachment count
const TASK_SELECT = `
  SELECT
    t.id,
    t.project_id   AS projectId,
    p.prefix       AS projectPrefix,
    t.number,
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
    (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id) AS attachmentCount
  FROM tasks t
  JOIN projects p ON p.id = t.project_id
  LEFT JOIN team_members m ON m.id = t.assignee_id
  LEFT JOIN team_members cr ON cr.id = t.created_by
`

// Find one task by id (undefined if not found)
function findTask(id) {
  return db.prepare(`${TASK_SELECT} WHERE t.id = ?`).get(id)
}

// Add "canDelete" so the app knows whether to show "Delete task"
function withPermissions(task, userId) {
  return { ...task, canDelete: canDeleteTask(task, userId) }
}

// Read and check the task data sent by the user
function readTaskInput(body, projectId) {
  const title = String(body?.title ?? '').trim()
  const description = String(body?.description ?? '').trim()
  const dueDate = String(body?.dueDate ?? '').trim()

  const raw = body?.assigneeId
  const assigneeId = raw === undefined || raw === null || raw === '' ? null : Number(raw)

  if (title === '') {
    return { error: 'Task title is required.' }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return { error: 'Due date is required (format YYYY-MM-DD).' }
  }
  if (assigneeId !== null) {
    if (!Number.isInteger(assigneeId)) {
      return { error: 'Assignee must be a team member id.' }
    }
    if (!isProjectMember(projectId, assigneeId)) {
      return { error: 'The selected person is not a member of this project.' }
    }
  }

  return { title, description, dueDate, assigneeId }
}

// ----- GET /api/tasks : list tasks (filter by ?projectId= and/or ?status=) -----
router.get('/', (req, res) => {
  const { projectId, status } = req.query
  const conditions = []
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

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const tasks = db.prepare(`${TASK_SELECT} ${where} ORDER BY t.due_date`).all(...params)
  res.json(tasks.map((task) => withPermissions(task, req.user.id)))
})

// ----- GET /api/tasks/:id : one task with its attachments -----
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

  res.json({ ...withPermissions(task, req.user.id), attachments })
})

// ----- POST /api/tasks : create a task inside a project -----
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

  // 4. Take the next number for this project (TM-1, TM-2, …)
  db.prepare('UPDATE projects SET last_task_number = last_task_number + 1 WHERE id = ?')
    .run(projectId)
  const { last_task_number: number } = db
    .prepare('SELECT last_task_number FROM projects WHERE id = ?')
    .get(projectId)

  // 5. Save the task
  const result = db
    .prepare(`
      INSERT INTO tasks
        (project_id, number, title, description, due_date, assignee_id, status, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      projectId,
      number,
      input.title,
      input.description,
      input.dueDate,
      input.assigneeId,
      status,
      req.user.id // the logged-in person is the creator
    )

  res.status(201).json(withPermissions(findTask(result.lastInsertRowid), req.user.id))
})

// ----- PUT /api/tasks/:id : update title, description, due date, assignee -----
router.put('/:id', (req, res) => {
  const task = findTask(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const input = readTaskInput(req.body, task.projectId)
  if (input.error) {
    return res.status(400).json({ error: input.error })
  }

  db.prepare(`
    UPDATE tasks
    SET title = ?, description = ?, due_date = ?, assignee_id = ?,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(input.title, input.description, input.dueDate, input.assigneeId, task.id)

  res.json(withPermissions(findTask(task.id), req.user.id))
})

// ----- PATCH /api/tasks/:id/status : change only the status -----
router.patch('/:id/status', (req, res) => {
  const status = req.body?.status
  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${STATUSES.join(', ')}` })
  }

  const result = db
    .prepare(`UPDATE tasks SET status = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(status, req.params.id)

  if (result.changes === 0) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  res.json(withPermissions(findTask(req.params.id), req.user.id))
})

// ----- DELETE /api/tasks/:id : delete a task and its uploaded files -----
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

  const files = db.prepare('SELECT stored_name FROM attachments WHERE task_id = ?').all(task.id)

  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id)

  for (const file of files) {
    fs.rmSync(path.join(UPLOAD_DIR, file.stored_name), { force: true })
  }

  res.status(204).end()
})

export default router