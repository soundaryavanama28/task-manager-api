// ===== People directory: where the "Search people" suggestions come from =====
// Uses DOS when the base URL, token and department number are set in .env,
// otherwise uses the sample people below.
//
// DOS steps (read-only, nothing in DOS is changed):
//   1. GET /api/employee/GetAllEmployeesByDepartment?department=<number>  -> App Dev ids
//   2. GET /api/employee/GetEmployeeDetailsById?employeeId=<id>           -> name, email, exit date
import { Router } from 'express'

const router = Router()

// ===== Settings (read from the .env file) =====
const DOS_BASE_URL = (process.env.DOS_API_BASE_URL ?? '').trim().replace(/\/+$/, '')
const DOS_TOKEN = (process.env.DOS_ACCESS_TOKEN ?? '').trim()
const DOS_DEPARTMENT_NUMBER = (process.env.DOS_DEPARTMENT_NUMBER ?? '').trim()
const ALLOWED_DEPARTMENT = (process.env.DOS_DEPARTMENT ?? 'App Dev').trim()

const USE_DOS = DOS_BASE_URL !== '' && DOS_TOKEN !== '' && DOS_DEPARTMENT_NUMBER !== ''

// Say which source is used (never print the token)
console.log(
  USE_DOS
    ? `People search: using DOS (${DOS_BASE_URL}), department ${DOS_DEPARTMENT_NUMBER} "${ALLOWED_DEPARTMENT}"`
    : 'People search: using sample people (DOS base URL, token or department number missing in .env)'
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

// ===== One GET request to DOS; returns the "data" part of the answer =====
async function dosGet(path) {
  let response
  try {
    response = await fetch(`${DOS_BASE_URL}${path}`, {
      headers: {
        Authorization: `Bearer ${DOS_TOKEN}`,
        Accept: 'application/json',
      },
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

  const body = await response.json()
  if (body.isSuccess === false) {
    throw new Error(body.message || 'DOS could not return the data.')
  }
  return body.data
}

// ===== Run a task for many items, a few at a time (to be gentle on DOS) =====
async function mapInBatches(items, batchSize, task) {
  const results = []
  for (let start = 0; start < items.length; start += batchSize) {
    const batch = items.slice(start, start + batchSize)
    results.push(...(await Promise.all(batch.map(task))))
  }
  return results
}

// ===== Turn one DOS employee's details into { id, name, email, department, hasLeft } =====
function toPerson(details) {
  // "E123 - Full Name" -> "Full Name"
  const fullName = String(details.employeeName ?? '').trim()
  const name = fullName.replace(/^E\d+\s*-\s*/i, '').trim()

  return {
    id: String(details.employeeId ?? ''),
    name,
    email: String(details.employeeEmail ?? '').trim(),
    department: String(details.departmentName ?? '').trim(),
    hasLeft: String(details.exitDate ?? '').trim() !== '', // has an exit date = left
  }
}

// ===== Load App Dev people from DOS =====
async function loadPeopleFromDos() {
  // 1. Who is in the department?
  const departmentList = await dosGet(
    `/api/employee/GetAllEmployeesByDepartment?department=${encodeURIComponent(DOS_DEPARTMENT_NUMBER)}`
  )
  const members = Array.isArray(departmentList) ? departmentList : []

  // 2. Details (email, exit date…) for each person, 10 at a time.
  //    If one person's details fail, skip that person instead of failing everything.
  const detailsList = await mapInBatches(members, 10, async (member) => {
    try {
      return await dosGet(
        `/api/employee/GetEmployeeDetailsById?employeeId=${encodeURIComponent(member.id)}`
      )
    } catch {
      return null
    }
  })

  // 3. Keep current employees of the allowed department who have a name and email
  const department = ALLOWED_DEPARTMENT.toLowerCase()

  return detailsList
    .filter((details) => details !== null)
    .map(toPerson)
    .filter(
      (person) =>
        person.name !== '' &&
        person.email !== '' &&
        !person.hasLeft &&
        person.department.toLowerCase() === department // safety check
    )
}

// ===== Remember the DOS list =====
// - The list is loaded once when the API starts, so the first search is fast.
// - After 30 minutes, searches still get the saved list straight away,
//   and a fresh copy is loaded quietly in the background.
// - If DOS fails later (e.g. expired token), the saved list keeps working.
const REFRESH_AFTER_MS = 30 * 60 * 1000
const cache = { people: null, savedAt: 0, loading: null }

// Start loading from DOS (or join a load that is already running)
function startLoading() {
  if (!cache.loading) {
    cache.loading = loadPeopleFromDos()
      .then((people) => {
        cache.people = people
        cache.savedAt = Date.now()
        cache.loading = null
        return people
      })
      .catch((err) => {
        cache.loading = null
        throw err
      })
  }
  return cache.loading
}

async function getPeopleFromDos() {
  // Saved list? Answer at once. Refresh in the background if it is old.
  if (cache.people) {
    if (Date.now() - cache.savedAt > REFRESH_AFTER_MS) {
      startLoading().catch((err) => {
        console.log(`People search: background refresh failed (${err.message}) - using the saved list`)
      })
    }
    return cache.people
  }

  // No saved list yet: wait for the load
  return startLoading()
}

// ===== Everyone allowed, from DOS or from the sample list =====
async function getAllowedPeople() {
  if (USE_DOS) {
    const people = await getPeopleFromDos()
    return people.map((person) => ({ id: person.id, name: person.name, email: person.email }))
  }

  const department = ALLOWED_DEPARTMENT.toLowerCase()
  return SAMPLE_PEOPLE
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

    res.json(matches) // all matching people (the list scrolls in the app)
})

// ----- GET /api/directory/source : which source is in use (for checking) -----
router.get('/source', (req, res) => {
  res.json({
    source: USE_DOS ? 'dos' : 'sample',
    department: ALLOWED_DEPARTMENT,
    departmentNumberSet: DOS_DEPARTMENT_NUMBER !== '',
  })
})

// ===== Load the list as soon as the API starts =====
if (USE_DOS) {
  getPeopleFromDos()
    .then((people) => console.log(`People search: ${people.length} people loaded from DOS`))
    .catch((err) => console.log(`People search: could not load from DOS yet - ${err.message}`))
}

export default router