// ===== Project endpoints =====
import { Router } from 'express'
import multer from 'multer'
import fs from 'node:fs'
import path from 'node:path'
import db from '../db.js'
import { UPLOAD_DIR } from './attachments.js'

const router = Router()

// ===== Project pictures are stored in uploads/avatars =====
const AVATAR_DIR = path.join(UPLOAD_DIR, 'avatars')
fs.mkdirSync(AVATAR_DIR, { recursive: true })

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp']

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: AVATAR_DIR,
    filename: (req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase()
      callback(null, `project-${req.params.id}-${Date.now()}${extension}`)
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 }, // 2 MB
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase()
    if (IMAGE_EXTENSIONS.includes(extension)) {
      callback(null, true)
    } else {
      callback(new Error('Please choose an image (PNG, JPG, GIF or WEBP).'))
    }
  },
})

// Shared query: project details + label + picture address + counts
const PROJECT_SELECT = `
  SELECT
    p.id,
    p.name,
    p.prefix,
    p.description,
    p.project_type AS projectType,
    CASE
      WHEN p.avatar IS NULL THEN NULL
      ELSE '/api/projects/' || p.id || '/avatar?v=' || p.avatar
    END AS avatarPath,
    p.created_at AS createdAt,
    (SELECT COUNT(*) FROM project_members pm WHERE pm.project_id = p.id) AS memberCount,
    (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS taskCount
  FROM projects p
`

function findProject(id) {
  return db.prepare(`${PROJECT_SELECT} WHERE p.id = ?`).get(id)
}

function getProjectMembers(projectId) {
  return db
    .prepare(`
      SELECT m.id, m.name, m.email
      FROM project_members pm
      JOIN team_members m ON m.id = pm.member_id
      WHERE pm.project_id = ?
      ORDER BY m.name
    `)
    .all(projectId)
}

// The full project (details + members), as sent to the app
function projectWithMembers(id) {
  return { ...findProject(id), members: getProjectMembers(id) }
}

// Read and check name, code, description and short label
function readProjectInput(body) {
  const name = String(body?.name ?? '').trim()
  const prefix = String(body?.prefix ?? '').trim().toUpperCase()
  const description = String(body?.description ?? '').trim()
  const projectType = String(body?.projectType ?? 'Software project').trim()

  if (name === '') {
    return { error: 'Project name is required.' }
  }
  if (!/^[A-Z][A-Z0-9]{1,5}$/.test(prefix)) {
    return { error: 'Code must be 2–6 letters or numbers, starting with a letter (for example WEB).' }
  }
  if (projectType === '' || projectType.length > 40) {
    return { error: 'Project label must be 1–40 characters.' }
  }

  return { name, prefix, description, projectType }
}

// Delete a picture file (if there is one)
function removeAvatarFile(fileName) {
  if (fileName) {
    fs.rmSync(path.join(AVATAR_DIR, fileName), { force: true })
  }
}

// ----- GET /api/projects : list all projects -----
router.get('/', (req, res) => {
  res.json(db.prepare(`${PROJECT_SELECT} ORDER BY p.name`).all())
})

// ----- GET /api/projects/:id : one project with its members -----
router.get('/:id', (req, res) => {
  if (!findProject(req.params.id)) {
    return res.status(404).json({ error: 'Project not found.' })
  }
  res.json(projectWithMembers(req.params.id))
})

// ----- POST /api/projects : create a project -----
router.post('/', (req, res) => {
  const input = readProjectInput(req.body)
  if (input.error) {
    return res.status(400).json({ error: input.error })
  }

  const memberIds = Array.isArray(req.body?.memberIds) ? req.body.memberIds.map(Number) : []
  for (const memberId of memberIds) {
    if (!db.prepare('SELECT id FROM team_members WHERE id = ?').get(memberId)) {
      return res.status(400).json({ error: `Team member ${memberId} does not exist.` })
    }
  }

  let projectId
  try {
    const result = db
      .prepare('INSERT INTO projects (name, prefix, description, project_type) VALUES (?, ?, ?, ?)')
      .run(input.name, input.prefix, input.description, input.projectType)
    projectId = result.lastInsertRowid
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(409).json({ error: `A project with the code "${input.prefix}" already exists.` })
    }
    throw err
  }

  const addMember = db.prepare('INSERT INTO project_members (project_id, member_id) VALUES (?, ?)')
  for (const memberId of new Set(memberIds)) {
    addMember.run(projectId, memberId)
  }

  res.status(201).json(projectWithMembers(projectId))
})

// ----- PUT /api/projects/:id : edit name, code, description, label -----
router.put('/:id', (req, res) => {
  if (!findProject(req.params.id)) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  const input = readProjectInput(req.body)
  if (input.error) {
    return res.status(400).json({ error: input.error })
  }

  try {
    db.prepare(`
      UPDATE projects
      SET name = ?, prefix = ?, description = ?, project_type = ?
      WHERE id = ?
    `).run(input.name, input.prefix, input.description, input.projectType, req.params.id)
  } catch (err) {
    if (err.message.includes('UNIQUE')) {
      return res.status(409).json({ error: `A project with the code "${input.prefix}" already exists.` })
    }
    throw err
  }

  res.json(projectWithMembers(req.params.id))
})

// ----- DELETE /api/projects/:id : delete a project, its tasks, files and picture -----
router.delete('/:id', (req, res) => {
  const project = db.prepare('SELECT avatar FROM projects WHERE id = ?').get(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  const files = db
    .prepare(`
      SELECT a.stored_name
      FROM attachments a
      JOIN tasks t ON t.id = a.task_id
      WHERE t.project_id = ?
    `)
    .all(req.params.id)

  db.prepare('DELETE FROM projects WHERE id = ?').run(req.params.id)

  for (const file of files) {
    fs.rmSync(path.join(UPLOAD_DIR, file.stored_name), { force: true })
  }
  removeAvatarFile(project.avatar)

  res.status(204).end()
})

// ----- POST /api/projects/:id/avatar : upload a project picture -----
router.post('/:id/avatar', (req, res) => {
  const project = db.prepare('SELECT id, avatar FROM projects WHERE id = ?').get(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  avatarUpload.single('avatar')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Picture is too large (maximum 2 MB).' })
      }
      return res.status(400).json({ error: err.message })
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Please choose a picture.' })
    }

    db.prepare('UPDATE projects SET avatar = ? WHERE id = ?').run(req.file.filename, project.id)
    removeAvatarFile(project.avatar) // delete the old picture

    res.json(projectWithMembers(project.id))
  })
})

// ----- GET /api/projects/:id/avatar : show the project picture -----
router.get('/:id/avatar', (req, res) => {
  const project = db.prepare('SELECT avatar FROM projects WHERE id = ?').get(req.params.id)
  if (!project || !project.avatar) {
    return res.status(404).json({ error: 'No picture.' })
  }
  res.sendFile(path.join(AVATAR_DIR, project.avatar))
})

// ----- DELETE /api/projects/:id/avatar : remove the project picture -----
router.delete('/:id/avatar', (req, res) => {
  const project = db.prepare('SELECT id, avatar FROM projects WHERE id = ?').get(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  db.prepare('UPDATE projects SET avatar = NULL WHERE id = ?').run(project.id)
  removeAvatarFile(project.avatar)

  res.json(projectWithMembers(project.id))
})

// ----- GET /api/projects/:id/members : list a project's members -----
router.get('/:id/members', (req, res) => {
  if (!findProject(req.params.id)) {
    return res.status(404).json({ error: 'Project not found.' })
  }
  res.json(getProjectMembers(req.params.id))
})

// ----- POST /api/projects/:id/members : add a person to a project -----
router.post('/:id/members', (req, res) => {
  const project = findProject(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  const memberId = Number(req.body?.memberId)
  if (!db.prepare('SELECT id FROM team_members WHERE id = ?').get(memberId)) {
    return res.status(400).json({ error: 'Please choose a valid team member.' })
  }

  try {
    db.prepare('INSERT INTO project_members (project_id, member_id) VALUES (?, ?)')
      .run(project.id, memberId)
  } catch (err) {
    if (err.message.includes('UNIQUE') || err.message.includes('PRIMARY KEY')) {
      return res.status(409).json({ error: 'This person is already in the project.' })
    }
    throw err
  }

  res.status(201).json(getProjectMembers(project.id))
})

// ----- DELETE /api/projects/:id/members/:memberId : remove a person -----
router.delete('/:id/members/:memberId', (req, res) => {
  const result = db
    .prepare('DELETE FROM project_members WHERE project_id = ? AND member_id = ?')
    .run(req.params.id, req.params.memberId)

  if (result.changes === 0) {
    return res.status(404).json({ error: 'This person is not in the project.' })
  }

  db.prepare('UPDATE tasks SET assignee_id = NULL WHERE project_id = ? AND assignee_id = ?')
    .run(req.params.id, req.params.memberId)

  res.status(204).end()
})

// ----- POST /api/projects/:id/members/bulk : add several people at once -----
// Body: { people: [ { name, email }, ... ] }
// Each person is added to the team (if new) and then to this project.
router.post('/:id/members/bulk', (req, res) => {
  const project = findProject(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Project not found.' })
  }

  const people = Array.isArray(req.body?.people) ? req.body.people : []
  if (people.length === 0) {
    return res.status(400).json({ error: 'Please select at least one person.' })
  }

  const findMember = db.prepare('SELECT id FROM team_members WHERE email = ?')
  const createMember = db.prepare('INSERT INTO team_members (name, email) VALUES (?, ?)')
  const addToProject = db.prepare(
    'INSERT OR IGNORE INTO project_members (project_id, member_id) VALUES (?, ?)'
  )

  for (const person of people) {
    const name = String(person?.name ?? '').trim()
    const email = String(person?.email ?? '').trim().toLowerCase()
    if (name === '' || !email.includes('@')) continue // skip anything invalid

    // Already in the team? Use them. Otherwise add them to the team first.
    let member = findMember.get(email)
    if (!member) {
      const result = createMember.run(name, email)
      member = { id: result.lastInsertRowid }
    }

    addToProject.run(project.id, member.id)
  }

  res.status(201).json(getProjectMembers(project.id))
})

export default router 