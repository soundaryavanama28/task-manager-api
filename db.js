// ===== Load SQLite (built into Node.js, nothing to install) =====
import { DatabaseSync } from 'node:sqlite'

// ===== Open the database file (it is created automatically if missing) =====
const db = new DatabaseSync('tasks.db')

// ===== Create the tables (only if they don't exist yet) =====
db.exec(`
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS team_members (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    email       TEXT NOT NULL UNIQUE,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS projects (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL,
    prefix            TEXT NOT NULL UNIQUE,
    description       TEXT NOT NULL DEFAULT '',
    project_type      TEXT NOT NULL DEFAULT 'Software project',
    avatar            TEXT,
    last_task_number  INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS project_members (
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member_id   INTEGER NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
    added_at    TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (project_id, member_id)
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    number       INTEGER,
    title        TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'todo'
                 CHECK (status IN ('todo', 'in_progress', 'in_review', 'done')),
    due_date     TEXT NOT NULL,
    assignee_id  INTEGER REFERENCES team_members(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS attachments (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    original_name  TEXT NOT NULL,
    stored_name    TEXT NOT NULL,
    mime_type      TEXT,
    size           INTEGER,
    uploaded_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Comments on tasks (deleted together with their task)
  CREATE TABLE IF NOT EXISTS comments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    author_id   INTEGER REFERENCES team_members(id) ON DELETE SET NULL,
    body        TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    edited_at   TEXT
  );
  -- Labels: coloured tags that belong to one project (e.g. "UI", "Backend")
  CREATE TABLE IF NOT EXISTS labels (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        TEXT NOT NULL COLLATE NOCASE,
    color       TEXT NOT NULL DEFAULT 'gray',
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (project_id, name)
  );

  -- Which labels are on which task (a task can have many labels)
  CREATE TABLE IF NOT EXISTS task_labels (
    task_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    label_id  INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, label_id)
  );
    -- Activity history: one row per change (who, what, when)
  CREATE TABLE IF NOT EXISTS activity (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    actor_id    INTEGER REFERENCES team_members(id) ON DELETE SET NULL,
    action      TEXT NOT NULL,
    details     TEXT NOT NULL DEFAULT '{}',
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- Logged-in sessions: one row per login (deleted on logout)
  CREATE TABLE IF NOT EXISTS sessions (
    token       TEXT PRIMARY KEY,
    member_id   INTEGER NOT NULL REFERENCES team_members(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at  TEXT NOT NULL
  );
`)

// ===== Helper: add a column to an existing table if it is missing =====
function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
  const exists = columns.some((existing) => existing.name === column)

  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    console.log(`Upgraded the ${table} table: added ${column}`)
  }
}

// ===== Upgrade older databases =====
addColumnIfMissing('tasks', 'project_id', 'INTEGER REFERENCES projects(id) ON DELETE CASCADE')
addColumnIfMissing('tasks', 'number', 'INTEGER')
addColumnIfMissing('projects', 'last_task_number', 'INTEGER NOT NULL DEFAULT 0')
addColumnIfMissing('projects', 'project_type', "TEXT NOT NULL DEFAULT 'Software project'")
addColumnIfMissing('projects', 'avatar', 'TEXT')
addColumnIfMissing('team_members', 'password_hash', 'TEXT') // empty = no login yet
addColumnIfMissing('comments', 'edited_at', 'TEXT')         // empty = never edited
// Who created a task / uploaded a file (empty for things made before login existed)
addColumnIfMissing('tasks', 'created_by', 'INTEGER REFERENCES team_members(id) ON DELETE SET NULL')
addColumnIfMissing('attachments', 'uploaded_by', 'INTEGER REFERENCES team_members(id) ON DELETE SET NULL')
// Task type ('task', 'bug' or 'subtask') and, for subtasks, the main task they belong to
addColumnIfMissing('tasks', 'type', "TEXT NOT NULL DEFAULT 'task'")
addColumnIfMissing('tasks', 'parent_id', 'INTEGER REFERENCES tasks(id) ON DELETE CASCADE')

// ===== Make sure at least one project exists, and move old data into it =====
const { count: projectCount } = db.prepare('SELECT COUNT(*) AS count FROM projects').get()

if (projectCount === 0) {
  const result = db
    .prepare('INSERT INTO projects (name, prefix, description) VALUES (?, ?, ?)')
    .run('My Task Manager', 'TM', 'My first project')

  const defaultProjectId = result.lastInsertRowid

  db.prepare('UPDATE tasks SET project_id = ? WHERE project_id IS NULL').run(defaultProjectId)
  db.prepare(
    'INSERT INTO project_members (project_id, member_id) SELECT ?, id FROM team_members'
  ).run(defaultProjectId)

  console.log('Created the default project "My Task Manager" (TM)')
}

// ===== Give existing tasks a number inside their project (runs once) =====
const { count: unnumbered } = db
  .prepare('SELECT COUNT(*) AS count FROM tasks WHERE number IS NULL')
  .get()

if (unnumbered > 0) {
  db.exec(`
    -- Each task's number = how many tasks in the same project were created up to it
    UPDATE tasks SET number = (
      SELECT COUNT(*) FROM tasks AS earlier
      WHERE earlier.project_id = tasks.project_id
        AND earlier.id <= tasks.id
    );

    -- Each project's counter = its highest task number
    UPDATE projects SET last_task_number = COALESCE(
      (SELECT MAX(number) FROM tasks WHERE tasks.project_id = projects.id), 0
    );
  `)
  console.log(`Numbered ${unnumbered} existing task(s) inside their projects`)
}

console.log('Database ready (tasks.db)')

// ===== Share the database with other files =====
export default db