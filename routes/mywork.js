// ===== "My Work": everything for the logged-in person, across all projects =====
import { Router } from 'express'
import db from '../db.js'

const router = Router()

// ----- GET /api/my-work -----
// Returns:
//   tasks         -> tasks, subtasks and bugs assigned to me that are not done yet
//   doneThisWeek  -> how many of my items were finished in the last 7 days
//   mentions      -> the latest comments where someone wrote "@My Name"
router.get('/my-work', (req, res) => {
  const me = req.user

  const tasks = db
    .prepare(`
      SELECT t.id,
             t.project_id  AS projectId,
             p.name        AS projectName,
             p.prefix      AS projectPrefix,
             t.number,
             t.type,
             t.title,
             t.status,
             t.due_date    AS dueDate,
             pt.title      AS parentTitle
      FROM tasks t
      JOIN projects p ON p.id = t.project_id
      LEFT JOIN tasks pt ON pt.id = t.parent_id
      WHERE t.assignee_id = ? AND t.status != 'done'
      ORDER BY (t.due_date = '') ASC, t.due_date ASC, t.id ASC
    `)
    .all(me.id)

  const { count: doneThisWeek } = db
    .prepare(`
      SELECT COUNT(*) AS count
      FROM tasks
      WHERE assignee_id = ? AND status = 'done' AND updated_at >= datetime('now', '-7 days')
    `)
    .get(me.id)

  const mentions = db
    .prepare(`
      SELECT c.id,
             c.body,
             c.created_at AS createdAt,
             COALESCE(m.name, 'Former member') AS authorName,
             t.id          AS taskId,
             t.project_id  AS projectId,
             t.number,
             t.title       AS taskTitle,
             p.prefix      AS projectPrefix
      FROM comments c
      JOIN tasks t ON t.id = c.task_id
      JOIN projects p ON p.id = t.project_id
      LEFT JOIN team_members m ON m.id = c.author_id
      WHERE instr(c.body, ?) > 0
        AND (c.author_id IS NULL OR c.author_id != ?)
      ORDER BY c.id DESC
      LIMIT 10
    `)
    .all(`@${me.name}`, me.id)

  res.json({ tasks, doneThisWeek, mentions })
})

export default router