// ===== People directory: where the "Search people" suggestions come from =====
import { Router } from 'express'

const router = Router()

// Only people from this department are offered in the app
const ALLOWED_DEPARTMENT = 'App Dev'

// Sample people for now. These are fake and will be replaced by the DOS employee list later.
// "department" stands in for the DOS field that says which team someone belongs to.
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

// ===== THE ONLY PART THAT CHANGES WHEN WE CONNECT DOS =====
// Returns everyone as a list of { id, name, email, department }
async function getAllPeople() {
  return SAMPLE_PEOPLE
}

// Keep only App Dev people, and only the fields the app needs
async function getAllowedPeople() {
  const everyone = await getAllPeople()

  return everyone
    .filter((person) => person.department === ALLOWED_DEPARTMENT)
    .map((person) => ({ id: person.id, name: person.name, email: person.email }))
}

// ----- GET /api/directory/people?search=... : suggested people -----
router.get('/people', async (req, res) => {
  const search = String(req.query.search ?? '').trim().toLowerCase()
  const people = await getAllowedPeople()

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

export default router