// ===== Login endpoints: sign up, log in, log out, "who am I?" =====
// Passwords are never saved as plain text: we save a scrambled version (a "hash").
// After logging in, the app gets a random "session token" and sends it with every request.
import { Router } from 'express'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import db from '../db.js'

const router = Router()

const SESSION_DAYS = 7 // stay logged in for 7 days
const MIN_PASSWORD_LENGTH = 8

// ===== Password helpers =====
// Save "salt:hash". The salt is random, so two equal passwords look different.
function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, 64).toString('hex')
  return `${salt}:${hash}`
}

function isCorrectPassword(password, saved) {
  const [salt, hash] = String(saved ?? '').split(':')
  if (!salt || !hash) return false
  const savedHash = Buffer.from(hash, 'hex')
  const typedHash = scryptSync(password, salt, 64)
  return savedHash.length === typedHash.length && timingSafeEqual(savedHash, typedHash)
}

// ===== Session helpers =====
function createSession(memberId) {
  const token = randomBytes(32).toString('hex')
  db.prepare(
    `INSERT INTO sessions (token, member_id, expires_at)
     VALUES (?, ?, datetime('now', ?))`
  ).run(token, memberId, `+${SESSION_DAYS} days`)
  return token
}

// The token is sent as "Authorization: Bearer <token>"
// (or as ?token=... for file downloads, where the browser can't add headers)
function readToken(req) {
  const header = String(req.headers.authorization ?? '')
  if (header.startsWith('Bearer ')) {
    return header.slice('Bearer '.length).trim()
  }
  return String(req.query.token ?? '').trim()
}

// Find the logged-in person for a token (or null)
function findUserByToken(token) {
  if (token === '') return null
  return (
    db
      .prepare(
        `SELECT m.id, m.name, m.email
         FROM sessions s
         JOIN team_members m ON m.id = s.member_id
         WHERE s.token = ? AND s.expires_at > datetime('now')`
      )
      .get(token) ?? null
  )
}

// ===== Guard: only logged-in people may continue =====
// Puts the person in req.user so other routes know who is asking.
export function requireLogin(req, res, next) {
  const user = findUserByToken(readToken(req))
  if (!user) {
    return res.status(401).json({ error: 'Please log in.' })
  }
  req.user = user
  next()
}

// ===== Read and check name / email / password =====
function readEmail(req) {
  return String(req.body?.email ?? '').trim().toLowerCase()
}

function readPassword(req) {
  return String(req.body?.password ?? '')
}

// ----- POST /api/auth/register : create an account -----
router.post('/register', (req, res) => {
  const name = String(req.body?.name ?? '').trim()
  const email = readEmail(req)
  const password = readPassword(req)

  if (name === '') {
    return res.status(400).json({ error: 'Please enter your name.' })
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email.' })
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return res
      .status(400)
      .json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` })
  }

  const existing = db
    .prepare('SELECT id, password_hash FROM team_members WHERE email = ?')
    .get(email)

  if (existing && existing.password_hash) {
    return res
      .status(409)
      .json({ error: 'An account with this email already exists. Please log in.' })
  }

  let memberId
  if (existing) {
    // Already added to a project (e.g. from DOS): just give them a password
    db.prepare('UPDATE team_members SET password_hash = ? WHERE id = ?').run(
      hashPassword(password),
      existing.id
    )
    memberId = existing.id
  } else {
    const result = db
      .prepare('INSERT INTO team_members (name, email, password_hash) VALUES (?, ?, ?)')
      .run(name, email, hashPassword(password))
    memberId = Number(result.lastInsertRowid)
  }

  const token = createSession(memberId)
  const user = db.prepare('SELECT id, name, email FROM team_members WHERE id = ?').get(memberId)
  res.status(201).json({ token, user })
})

// ----- POST /api/auth/login : log in with email + password -----
router.post('/login', (req, res) => {
  const email = readEmail(req)
  const password = readPassword(req)

  if (email === '' || password === '') {
    return res.status(400).json({ error: 'Please enter your email and password.' })
  }

  const member = db
    .prepare('SELECT id, name, email, password_hash FROM team_members WHERE email = ?')
    .get(email)

  // Same message for "no such email" and "wrong password" (safer)
  if (!member || !isCorrectPassword(password, member.password_hash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' })
  }

  // Tidy up: remove this person's expired sessions
  db.prepare("DELETE FROM sessions WHERE member_id = ? AND expires_at <= datetime('now')").run(
    member.id
  )

  const token = createSession(member.id)
  res.json({ token, user: { id: member.id, name: member.name, email: member.email } })
})

// ----- GET /api/auth/me : who is logged in? -----
router.get('/me', requireLogin, (req, res) => {
  res.json({ user: req.user })
})

// ----- POST /api/auth/logout : end this session -----
router.post('/logout', (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(readToken(req))
  res.status(204).end()
})

export default router