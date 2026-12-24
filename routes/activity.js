// ===== Activity history: who changed what in a task, and when =====
// Other routes call logActivity(...) whenever something changes.
// The app reads the history with GET /api/tasks/:id/activity.
import { Router } from 'express'
import db from '../db.js'

const router = Router()

// Save one history entry.
// action  = a short word like 'status' or 'assignee'
// details = extra facts, e.g. { from: 'todo', to: 'done' } (saved as JSON text)
export function logActivity(taskId, actorId, action, details = {}) {
  db.prepare(
    'INSERT INTO activity (task_id, actor_id, action, details) VALUES (?, ?, ?, ?)'
  ).run(taskId, actorId, action, JSON.stringify(details))
}

// Compare a task before and after an edit, and save one entry per changed field.
// before / after = tasks as returned by the task query (with assigneeName etc.)
export function logTaskChanges(before, after, actorId) {
  if (before.title !== after.title) {
    logActivity(after.id, actorId, 'title', { from: before.title, to: after.title })
  }
  if (before.description !== after.description) {
    logActivity(after.id, actorId, 'description')
  }
  if (before.type !== after.type) {
    logActivity(after.id, actorId, 'type', { from: before.type, to: after.type })
  }
  if (before.dueDate !== after.dueDate) {
    logActivity(after.id, actorId, 'due_date', { from: before.dueDate, to: after.dueDate })
  }
  if (before.assigneeId !== after.assigneeId) {
    logActivity(after.id, actorId, 'assignee', {
      from: before.assigneeName ?? null,
      to: after.assigneeName ?? null,
    })
  }
  if (before.status !== after.status) {
    logActivity(after.id, actorId, 'status', { from: before.status, to: after.status })
  }
}

// ----- GET /api/tasks/:id/activity : the history of a task (newest first) -----
router.get('/tasks/:id/activity', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ?').get(req.params.id)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const entries = db
    .prepare(`
      SELECT a.id,
             a.action,
             a.details,
             a.created_at AS createdAt,
             COALESCE(m.name, 'Former member') AS actorName
      FROM activity a
      LEFT JOIN team_members m ON m.id = a.actor_id
      WHERE a.task_id = ?
      ORDER BY a.id DESC
    `)
    .all(task.id)
    .map((entry) => ({ ...entry, details: JSON.parse(entry.details || '{}') }))

  res.json(entries)
})

export default router