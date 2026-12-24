// ===== Attachment (document upload) endpoints =====
import { Router } from 'express'
import multer from 'multer'
import fs from 'node:fs'
import path from 'node:path'
import db from '../db.js'
import { canRemoveAttachment } from './permissions.js'
import { logActivity } from './activity.js'

const router = Router()

// ===== Where uploaded files are stored =====
export const UPLOAD_DIR = path.resolve('uploads')
fs.mkdirSync(UPLOAD_DIR, { recursive: true }) // create the folder if missing

// ===== Upload rules =====
const MAX_FILE_SIZE = 10 * 1024 * 1024 // 10 MB
const ALLOWED_EXTENSIONS = [
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.txt', '.csv', '.png', '.jpg', '.jpeg', '.gif', '.zip',
]

// ===== How and where multer saves each file =====
const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase()
    const uniqueName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`
    callback(null, uniqueName)
  },
})

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase()
    if (ALLOWED_EXTENSIONS.includes(extension)) {
      callback(null, true) // accept the file
    } else {
      callback(new Error(`File type not allowed. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}`))
    }
  },
})

// Shared query: attachment details (with friendly names)
const ATTACHMENT_SELECT = `
  SELECT a.id,
         a.task_id       AS taskId,
         a.original_name AS originalName,
         a.mime_type     AS mimeType,
         a.size,
         a.uploaded_at   AS uploadedAt,
         a.uploaded_by   AS uploadedBy,
         u.name          AS uploadedByName
  FROM attachments a
  LEFT JOIN team_members u ON u.id = a.uploaded_by
`

// The task details the permission rules need
function findTaskForRules(taskId) {
  return db
    .prepare('SELECT id, project_id AS projectId, created_by AS createdBy FROM tasks WHERE id = ?')
    .get(taskId)
}

// Add "canRemove" so the app knows whether to show "Remove"
function withPermissions(file, task, userId) {
  return { ...file, canRemove: canRemoveAttachment(file.uploadedBy, task, userId) }
}

// ----- POST /api/tasks/:taskId/attachments : upload a file -----
router.post('/tasks/:taskId/attachments', (req, res) => {
  // 1. Make sure the task exists
  const task = findTaskForRules(req.params.taskId)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  // 2. Let multer receive and save the file (form field name: "file")
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File is too large (maximum 10 MB).' })
      }
      return res.status(400).json({ error: err.message })
    }

    if (!req.file) {
      return res.status(400).json({ error: 'Please choose a file to upload.' })
    }

    // 3. Save the file details in the database
    const result = db
      .prepare(`
        INSERT INTO attachments
          (task_id, original_name, stored_name, mime_type, size, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        task.id,
        req.file.originalname,
        req.file.filename,
        req.file.mimetype,
        req.file.size,
        req.user.id // the logged-in person is the uploader
      )

    const attachment = db
      .prepare(`${ATTACHMENT_SELECT} WHERE a.id = ?`)
      .get(result.lastInsertRowid)

    logActivity(task.id, req.user.id, 'file_added', { name: req.file.originalname })

    res.status(201).json(withPermissions(attachment, task, req.user.id))
  })
})

// ----- GET /api/tasks/:taskId/attachments : list a task's files -----
router.get('/tasks/:taskId/attachments', (req, res) => {
  const task = findTaskForRules(req.params.taskId)
  if (!task) {
    return res.status(404).json({ error: 'Task not found.' })
  }

  const attachments = db
    .prepare(`${ATTACHMENT_SELECT} WHERE a.task_id = ? ORDER BY a.uploaded_at`)
    .all(task.id)

  res.json(attachments.map((file) => withPermissions(file, task, req.user.id)))
})

// ----- GET /api/attachments/:id/download : download a file -----
router.get('/attachments/:id/download', (req, res) => {
  const file = db
    .prepare('SELECT original_name, stored_name FROM attachments WHERE id = ?')
    .get(req.params.id)

  if (!file) {
    return res.status(404).json({ error: 'Attachment not found.' })
  }

  const filePath = path.join(UPLOAD_DIR, file.stored_name)
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'The file is missing on the server.' })
  }

  // Send the file, using its original name for the download
  res.download(filePath, file.original_name)
})

// ----- DELETE /api/attachments/:id : delete a file -----
// Allowed for the person who uploaded it, or the person who created the task.
router.delete('/attachments/:id', (req, res) => {
  const file = db
    .prepare('SELECT stored_name, original_name, task_id, uploaded_by FROM attachments WHERE id = ?')
    .get(req.params.id)

  if (!file) {
    return res.status(404).json({ error: 'Attachment not found.' })
  }

  const task = findTaskForRules(file.task_id)
  if (!canRemoveAttachment(file.uploaded_by, task, req.user.id)) {
    return res.status(403).json({
      error: 'Only the person who uploaded this file, or who created the task, can remove it.',
    })
  }

  // Remove the database record, then the file itself
  db.prepare('DELETE FROM attachments WHERE id = ?').run(req.params.id)
  fs.rmSync(path.join(UPLOAD_DIR, file.stored_name), { force: true })

  logActivity(file.task_id, req.user.id, 'file_removed', { name: file.original_name })

  res.status(204).end()
})

export default router