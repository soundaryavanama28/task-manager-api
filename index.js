// ===== Load the tools we installed =====
import express from 'express'
import cors from 'cors'
import db from './db.js'
import membersRouter from './routes/members.js'
import projectsRouter from './routes/projects.js'
import tasksRouter from './routes/tasks.js'
import attachmentsRouter from './routes/attachments.js'
import directoryRouter from './routes/directory.js'
import commentsRouter from './routes/comments.js'
import labelsRouter from './routes/labels.js'
import activityRouter from './routes/activity.js'
import myWorkRouter from './routes/mywork.js'
import authRouter, { requireLogin } from './routes/auth.js'

// ===== Create the API app =====
const app = express()
const PORT = 4000

// ===== Settings =====
app.use(cors())          // allow the React app (port 5173) to call this API
app.use(express.json())  // understand JSON data sent by the React app

// ===== Health check: confirms the API and database are working =====
app.get('/api/health', (req, res) => {
  const tasks = db.prepare('SELECT COUNT(*) AS count FROM tasks').get()
  const projects = db.prepare('SELECT COUNT(*) AS count FROM projects').get()

  res.json({
    status: 'ok',
    message: 'Task Manager API is running',
    projectsInDatabase: projects.count,
    tasksInDatabase: tasks.count,
  })
})

// ===== Routes anyone can use (no login needed) =====
app.use('/api/auth', authRouter)           // sign up, log in, log out

// ===== The lock: everything below needs a logged-in person =====
// Project pictures stay open, because the browser loads <img> pictures
// without our login pass (they are only small logos).
app.use('/api', (req, res, next) => {
  const isProjectPicture = req.method === 'GET' && /^\/projects\/\d+\/avatar$/.test(req.path)
  if (isProjectPicture) {
    return next()
  }
  requireLogin(req, res, next)
})

// ===== Routes that need login =====
app.use('/api/members', membersRouter)     // team member endpoints
app.use('/api/projects', projectsRouter)   // project endpoints
app.use('/api/tasks', tasksRouter)         // task endpoints
app.use('/api/directory', directoryRouter) // "Search people" suggestions
app.use('/api', commentsRouter)            // comments on tasks
app.use('/api', labelsRouter)              // labels (coloured tags) on tasks
app.use('/api', activityRouter)            // activity history of tasks
app.use('/api', myWorkRouter)              // "My Work" page (my tasks across projects)
app.use('/api', attachmentsRouter)         // file upload endpoints

// ===== Start the server =====
app.listen(PORT, (error) => {
  if (error) {
    console.error(`Could not start the API: ${error.message}`)
    console.error('Tip: the API may already be running in another terminal.')
    return
  }
  console.log(`API running at http://localhost:${PORT}`)
})