// ===== Comments on tasks =====
// Every comment remembers who wrote it (the logged-in person).
// Only the person who wrote a comment can edit or delete it.
import { Router } from 'express'
import db from '../db.js'
import { logActivity } from './activity.js'

const router = Router()

const MAX_COMMENT_LENGTH = 2000

// The columns sent to the app. "isMine" tells the app whether to show Edit / Delete.
const COMMENT_SELECT = `
  SELECT c.id,
         c.task_id    AS taskId,
         c.body,
         c.created_at AS createdAt,
         c.edited_at  AS editedAt,
         c.author_id  AS authorId,
         COALESCE(m.name, 'Former member') AS authorName,
         (c.author_id = ?) AS isMine
  FROM comments c
  LEFT JOIN team_members m ON m.id = c.author_id
`

function toComment(row) {
  return { ...row, isMine: row.isMine === 1 }
}

function getComment(id, userId) {
  return toComment(db.prepare(`${COMMENT_SELECT} WHERE c.id = ?`).get(userId, id))
}

// Check the comment text; returns an error message, or '' when it is fine
function checkBody(body) {
  if (body === '') return 'Please write a comment first.'
  if (body.length > MAX_COMMENT_LENGTH) {
    return `A comment can be at most ${MAX_COMMENT_LENGTH} characters.`
  }
  return ''
}

// Find a comment and make sure the logged-in person wrote it.
// Sends the error reply itself and returns null when not allowed.
function findOwnComment(req, res, action) {
  const comment = db.prepare('SELECT id, author_id FROM comments WHERE id = ?').get(req.params.id)
  if (!comment) {
    res.status(404).json({ error: 'Comment not found.' })
    return null
  }
  if (comment.author_id !== req.user.id) {
    res.status(403).json({ error: `You can only ${action} your own comments.` })
    return null
  }
  return comment
}

// ----- GET /api/tasks/:taskId/comments : all comments of a task (newest first) -----
router.get('/tasks/:taskId/comments', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ?').get(req.params.taskId)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const comments = db
    .prepare(`${COMMENT_SELECT} WHERE c.task_id = ? ORDER BY c.id DESC`)
    .all(req.user.id, task.id)

  res.json(comments.map(toComment))
})

// ----- POST /api/tasks/:taskId/comments : add a comment -----
router.post('/tasks/:taskId/comments', (req, res) => {
  const task = db.prepare('SELECT id FROM tasks WHERE id = ?').get(req.params.taskId)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const body = String(req.body?.body ?? '').trim()
  const problem = checkBody(body)
  if (problem) {
    return res.status(400).json({ error: problem })
  }

  const result = db
    .prepare('INSERT INTO comments (task_id, author_id, body) VALUES (?, ?, ?)')
    .run(task.id, req.user.id, body)

    logActivity(task.id, req.user.id, 'comment_added')
    res.status(201).json(getComment(result.lastInsertRowid, req.user.id))
})

// ----- PUT /api/comments/:id : edit your own comment -----
router.put('/comments/:id', (req, res) => {
  const comment = findOwnComment(req, res, 'edit')
  if (!comment) return

  const body = String(req.body?.body ?? '').trim()
  const problem = checkBody(body)
  if (problem) {
    return res.status(400).json({ error: problem })
  }

  db.prepare("UPDATE comments SET body = ?, edited_at = datetime('now') WHERE id = ?").run(
    body,
    comment.id
  )

  res.json(getComment(comment.id, req.user.id))
})

// ----- DELETE /api/comments/:id : delete your own comment -----
router.delete('/comments/:id', (req, res) => {
  const comment = findOwnComment(req, res, 'delete')
  if (!comment) return

  db.prepare('DELETE FROM comments WHERE id = ?').run(comment.id)
  res.status(204).end()
})

export default router