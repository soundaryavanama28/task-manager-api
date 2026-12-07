// ===== Load the tools we installed =====
import express from 'express'
import cors from 'cors'
import db from './db.js'
import membersRouter from './routes/members.js'
import projectsRouter from './routes/projects.js'
import tasksRouter from './routes/tasks.js'
import attachmentsRouter from './routes/attachments.js'
import directoryRouter from './routes/directory.js'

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

// ===== Routes =====
app.use('/api/members', membersRouter)     // team member endpoints
app.use('/api/projects', projectsRouter)   // project endpoints
app.use('/api/tasks', tasksRouter)         // task endpoints
app.use('/api/directory', directoryRouter) // "Search people" suggestions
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