// ===== Team member endpoints =====
import { Router } from 'express'
import db from '../db.js'

const router = Router()

// Only these columns are ever sent to the app (never the password)
const MEMBER_COLUMNS = 'id, name, email, created_at'

// ----- GET /api/members : list all team members -----
router.get('/', (req, res) => {
  const members = db
    .prepare(`SELECT ${MEMBER_COLUMNS} FROM team_members ORDER BY name`)
    .all()

  res.json(members)
})

// ----- POST /api/members : add a new team member -----
router.post('/', (req, res) => {
  // Read the data sent by the user (empty text if missing)
  const name = String(req.body?.name ?? '').trim()
  const email = String(req.body?.email ?? '').trim().toLowerCase()

  // Validation
  if (name === '') {
    return res.status(400).json({ error: 'Name is required.' })
  }
  if (!email.includes('@')) {
    return res.status(400).json({ error: 'A valid email is required.' })
  }

  try {
    // Save to the database
    const result = db
      .prepare('INSERT INTO team_members (name, email) VALUES (?, ?)')
      .run(name, email)

    // Read back the saved member and send it to the user
    const member = db
      .prepare(`SELECT ${MEMBER_COLUMNS} FROM team_members WHERE id = ?`)
      .get(result.lastInsertRowid)

    res.status(201).json(member)
  } catch (err) {
    // The email column is UNIQUE, so duplicates are rejected
    if (err.message.includes('UNIQUE')) {
      return res
        .status(409)
        .json({ error: 'A team member with this email already exists.' })
    }
    throw err
  }
})

// ----- DELETE /api/members/:id : remove a team member -----
router.delete('/:id', (req, res) => {
  const result = db
    .prepare('DELETE FROM team_members WHERE id = ?')
    .run(req.params.id)

  if (result.changes === 0) {
    return res.status(404).json({ error: 'Team member not found.' })
  }

  res.status(204).end()
})

export default router