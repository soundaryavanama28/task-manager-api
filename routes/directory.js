// ===== People directory: where the "Search people" suggestions come from =====
// Uses DOS when DOS_API_BASE_URL and DOS_ACCESS_TOKEN are set in .env,
// otherwise uses the sample people below.
import { Router } from 'express'

const router = Router()

// ===== Settings (read from the .env file) =====
const DOS_BASE_URL = (process.env.DOS_API_BASE_URL ?? '').trim().replace(/\/+$/, '')
const DOS_TOKEN = (process.env.DOS_ACCESS_TOKEN ?? '').trim()
const ALLOWED_DEPARTMENT = (process.env.DOS_DEPARTMENT ?? 'App Dev').trim()

const USE_DOS = DOS_BASE_URL !== '' && DOS_TOKEN !== ''

// Say which source is used (never print the token)
console.log(
  USE_DOS
    ? `People search: using DOS (${DOS_BASE_URL}), department "${ALLOWED_DEPARTMENT}"`
    : 'People search: using sample people (DOS not configured in .env)'
)

// ===== Sample people (used while DOS is not configured). Fake data. =====
const SAMPLE_PEOPLE = [
  { id: 'S1', name: 'Anita Kumar', email: 'anita.kumar@example.com', department: 'App Dev' },
  { id: 'S2', name: 'Rahul Jain', email: 'rahul.jain@example.com', department: 'App Dev' },
  { id: 'S3', name: 'Ravi Shankar', email: 'ravi.shankar@example.com', department: 'Data Engineering' },
  { id: 'S4', name: 'Ramya M', email: 'ramya.m@example.com', department: 'App Dev' },
  { id: 'S5', name: 'Meera Sharma', email: 'meera.sharma@example.com', department: 'App Dev' },
  { id: 'S6', name: 'Arjun Reddy', email: 'arjun.reddy@example.com', department: 'QA' },
  { id: 'S7', name: 'Divya Nair', email: 'divya.nair@example.com', department: 'App Dev' },
  { id: 'S8', name: 'Karan Mehta', email: 'karan.mehta@example.com', department: 'Data Engineering' },
  { id: 'S9', name: 'Sneha Patil', email: 'sneha.patil@example.com', department: 'App Dev' },
  { id: 'S10', name: 'Vikram Rao', email: 'vikram.rao@example.com', department: 'DevOps' },
  { id: 'S11', name: 'Pooja Iyer', email: 'pooja.iyer@example.com', department: 'App Dev' },
  { id: 'S12', name: 'Nikhil Gupta', email: 'nikhil.gupta@example.com', department: 'QA' },
]

// ===== Turn one DOS employee into { id, name, email, department } =====
// ⚠️ These field names are GUESSES. When we see a real DOS response,
//    we change only this function to match it.
function toPerson(employee) {
  return {
    id: String(employee.employeeId ?? employee.id ?? ''),
    name: String(employee.employeeName ?? employee.name ?? '').trim(),
    email: String(employee.email ?? employee.emailId ?? '').trim(),
    department: String(employee.department ?? employee.circle ?? '').trim(),
  }
}

// ===== Get employees from DOS (remembered for 5 minutes) =====
const CACHE_TIME_MS = 5 * 60 * 1000
let cache = { people: null, savedAt: 0 }

async function getPeopleFromDos() {
  // Use the remembered list if it is still fresh
  if (cache.people && Date.now() - cache.savedAt < CACHE_TIME_MS) {
    return cache.people
  }

  let response
  try {
    response = await fetch(`${DOS_BASE_URL}/api/employee/GetAllEmployeeDetails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${DOS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15000), // give up after 15 seconds
    })
  } catch {
    throw new Error('Could not reach DOS. Check the base URL, and whether you need the VPN.')
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error('DOS did not accept the access token. It may have expired.')
  }
  if (!response.ok) {
    throw new Error(`DOS returned an error (status ${response.status}).`)
  }

  const data = await response.json()

  // The list may come directly as [ … ] or wrapped, like { data: [ … ] }
  const list = Array.isArray(data) ? data : data.data ?? data.result ?? data.employees ?? []

  const people = list.map(toPerson).filter((person) => person.name !== '' && person.email !== '')

  cache = { people, savedAt: Date.now() }
  return people
}

// ===== Everyone, from DOS or from the sample list =====
async function getAllPeople() {
  return USE_DOS ? getPeopleFromDos() : SAMPLE_PEOPLE
}

// Keep only the allowed department, and only the fields the app needs
async function getAllowedPeople() {
  const everyone = await getAllPeople()
  const department = ALLOWED_DEPARTMENT.toLowerCase()

  return everyone
    .filter((person) => person.department.toLowerCase() === department)
    .map((person) => ({ id: person.id, name: person.name, email: person.email }))
}

// ----- GET /api/directory/people?search=... : suggested people -----
router.get('/people', async (req, res) => {
  const search = String(req.query.search ?? '').trim().toLowerCase()

  let people
  try {
    people = await getAllowedPeople()
  } catch (err) {
    return res.status(502).json({ error: err.message })
  }

  const matches =
    search === ''
      ? people
      : people.filter(
          (person) =>
            person.name.toLowerCase().includes(search) ||
            person.email.toLowerCase().includes(search)
        )

  res.json(matches.slice(0, 10)) // at most 10 suggestions
})

// ----- GET /api/directory/source : which source is in use (for checking) -----
router.get('/source', (req, res) => {
  res.json({ source: USE_DOS ? 'dos' : 'sample', department: ALLOWED_DEPARTMENT })
})

export default router