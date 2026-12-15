// ===== Who is allowed to delete what =====
// Shared by the task and attachment routes.
import db from '../db.js'

// Is this person a member of this project?
export function isProjectMember(projectId, memberId) {
  const row = db
    .prepare('SELECT 1 FROM project_members WHERE project_id = ? AND member_id = ?')
    .get(projectId, memberId)
  return Boolean(row)
}

// Delete a task: only the person who created it.
// Older tasks (made before login existed) have no creator:
// then any member of that project may delete them.
export function canDeleteTask(task, userId) {
  if (task.createdBy !== null) {
    return task.createdBy === userId
  }
  return isProjectMember(task.projectId, userId)
}

// Remove a file: the person who uploaded it, or the person who created the task.
// Older files (no uploader) follow the task rule above.
export function canRemoveAttachment(uploadedBy, task, userId) {
  if (uploadedBy !== null && uploadedBy === userId) {
    return true
  }
  if (task.createdBy !== null) {
    return task.createdBy === userId
  }
  return uploadedBy === null && isProjectMember(task.projectId, userId)
}