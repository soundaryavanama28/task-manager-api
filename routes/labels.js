// ===== Labels: coloured tags like "UI" or "Backend" =====
// Each project has its own labels. Anyone in the app can create them and put them on tasks,
// subtasks and bugs.
import { Router } from 'express'
import db from '../db.js'
import { logActivity } from './activity.js'

const router = Router()

// The colours a label can have (the app turns these names into real colours)
export const LABEL_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple']

const MAX_LABEL_LENGTH = 30
const MAX_LABELS_PER_TASK = 3 // change to 2 if you want fewer

const LABEL_SELECT = 'SELECT id, project_id AS projectId, name, color FROM labels'

// The labels currently on a task, sorted by name
function getTaskLabels(taskId) {
  return db
    .prepare(`
      SELECT l.id, l.name, l.color
      FROM task_labels tl
      JOIN labels l ON l.id = tl.label_id
      WHERE tl.task_id = ?
      ORDER BY l.name
    `)
    .all(taskId)
}

// ----- GET /api/projects/:id/labels : all labels of a project -----
router.get('/projects/:id/labels', (req, res) => {
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  res.json(db.prepare(`${LABEL_SELECT} WHERE project_id = ? ORDER BY name`).all(project.id))
})

// ----- POST /api/projects/:id/labels : create a label -----
router.post('/projects/:id/labels', (req, res) => {
  const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  const name = String(req.body?.name ?? '').trim()
  const color = String(req.body?.color ?? 'gray')

  if (name === '') {
    return res.status(400).json({ error: 'Please enter a label name.' })
  }
  if (name.length > MAX_LABEL_LENGTH) {
    return res
      .status(400)
      .json({ error: `A label can be at most ${MAX_LABEL_LENGTH} characters.` })
  }
  if (!LABEL_COLORS.includes(color)) {
    return res.status(400).json({ error: 'Please choose one of the label colours.' })
  }

  // Same name already in this project (ignoring capital letters)?
  const existing = db
    .prepare(`${LABEL_SELECT} WHERE project_id = ? AND name = ?`)
    .get(project.id, name)
  if (existing) {
    return res.status(409).json({ error: `A label called "${existing.name}" already exists.` })
  }

  const result = db
    .prepare('INSERT INTO labels (project_id, name, color) VALUES (?, ?, ?)')
    .run(project.id, name, color)

  res.status(201).json(db.prepare(`${LABEL_SELECT} WHERE id = ?`).get(result.lastInsertRowid))
})

// ----- PUT /api/tasks/:id/labels : set the labels on a task -----
// Body: { labelIds: [1, 4, 7] } -> the task gets exactly these labels
router.put('/tasks/:id/labels', (req, res) => {
  const task = db.prepare('SELECT id, project_id FROM tasks WHERE id = ?').get(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const labelIds = Array.isArray(req.body?.labelIds) ? req.body.labelIds.map(Number) : null
  if (labelIds === null || labelIds.some((id) => !Number.isInteger(id))) {
    return res.status(400).json({ error: 'labelIds must be a list of label ids.' })
  }

  if (new Set(labelIds).size > MAX_LABELS_PER_TASK) {
    return res
      .status(400)
      .json({ error: `A task can have at most ${MAX_LABELS_PER_TASK} labels.` })
  }

  // Every label must belong to the task's project
  const findLabel = db.prepare('SELECT id FROM labels WHERE id = ? AND project_id = ?')
  for (const id of labelIds) {
    if (!findLabel.get(id, task.project_id)) {
      return res.status(400).json({ error: 'One of the labels does not belong to this project.' })
    }
  }

  // Remember the old labels (for the history)
  const before = getTaskLabels(task.id)

  // Replace the old labels with the new list
  db.prepare('DELETE FROM task_labels WHERE task_id = ?').run(task.id)
  const addLabel = db.prepare('INSERT OR IGNORE INTO task_labels (task_id, label_id) VALUES (?, ?)')
  for (const id of labelIds) {
    addLabel.run(task.id, id)
  }

  // History: which labels were added / removed
  const after = getTaskLabels(task.id)
  const added = after.filter((l) => !before.some((b) => b.id === l.id)).map((l) => l.name)
  const removed = before.filter((b) => !after.some((l) => l.id === b.id)).map((b) => b.name)
  if (added.length > 0 || removed.length > 0) {
    logActivity(task.id, req.user.id, 'labels', { added, removed })
  }

  res.json(after)
})

export default router