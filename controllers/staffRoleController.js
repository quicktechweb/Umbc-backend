import StaffRole from '../models/StaffRole.js'
import Staff from '../models/Staff.js'
import { escapeRegex } from '../utils/pagination.js'
import { bad, findByIdOrCode, permissionsNotAllowed, readPermissions, text } from './hrShared.js'

/**
 * Users & Employees › Roles & Permissions
 *
 *   GET    /api/admin/roles?search          roles + how many staff use each
 *   GET    /api/admin/roles/:id             role + its staff
 *   POST   /api/admin/roles                 { name, description, permissions[], color }
 *   PUT    /api/admin/roles/:id             staff on the role follow the new permissions
 *                                           (except staff with customised permissions)
 *   DELETE /api/admin/roles/:id             only when no staff uses it
 */

const COLORS = ['brand', 'info', 'success', 'warning', 'danger', 'neutral']

const toRoleResponse = (r, counts = {}) => ({
  _id: r._id,
  roleId: r.roleId,
  name: r.name,
  description: r.description,
  color: r.color,
  permissions: r.permissions || [],
  permissionCount: (r.permissions || []).length,
  staffCount: counts[String(r._id)] || 0,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
})

async function staffCounts() {
  const rows = await Staff.aggregate([{ $match: { role: { $ne: null } } }, { $group: { _id: '$role', n: { $sum: 1 } } }])
  return Object.fromEntries(rows.map((r) => [String(r._id), r.n]))
}

async function readRole(body, existing, actor) {
  const errors = {}
  const doc = {}
  if (!existing || body.name !== undefined) {
    doc.name = text(body.name, 60)
    if (doc.name.length < 2) errors.name = 'Role name is required'
    else {
      const clash = await StaffRole.findOne({ name: doc.name, ...(existing ? { _id: { $ne: existing._id } } : {}) }).collation({ locale: 'en', strength: 2 })
      if (clash) errors.name = 'A role with this name already exists'
    }
  }
  if (body.description !== undefined) doc.description = text(body.description, 300)
  if (body.color !== undefined) doc.color = COLORS.includes(body.color) ? body.color : 'brand'
  if (!existing || body.permissions !== undefined) {
    doc.permissions = readPermissions(body.permissions)
    const denied = permissionsNotAllowed(actor, doc.permissions)
    if (denied.length) errors.permissions = `You can't give permissions you don't have (${denied.length})`
  }
  return { doc, errors }
}

/** GET /api/admin/roles */
export async function listRoles(req, res, next) {
  try {
    const search = text(req.query.search, 60)
    const filter = search ? { $or: [{ name: new RegExp(escapeRegex(search), 'i') }, { roleId: new RegExp(escapeRegex(search), 'i') }] } : {}
    const [roles, counts, owners] = await Promise.all([
      StaffRole.find(filter).sort({ createdAt: 1 }).lean(),
      staffCounts(),
      Staff.countDocuments({ isOwner: true }),
    ])
    const data = roles.map((r) => toRoleResponse(r, counts))
    res.json({
      success: true,
      data,
      summary: {
        roles: data.length,
        assignedStaff: data.reduce((s, r) => s + r.staffCount, 0),
        unusedRoles: data.filter((r) => !r.staffCount).length,
        superAdmins: owners,
      },
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/admin/roles/:id */
export async function getRole(req, res, next) {
  try {
    const role = await findByIdOrCode(StaffRole, 'roleId', req.params.id)
    if (!role) return bad(res, 'Role not found', 404)
    const staff = await Staff.find({ role: role._id }).select('staffId name email designation status customPermissions').sort({ name: 1 }).lean()
    res.json({ success: true, data: { ...toRoleResponse(role.toObject(), { [String(role._id)]: staff.length }), staff } })
  } catch (error) {
    next(error)
  }
}

/** POST /api/admin/roles */
export async function createRole(req, res, next) {
  try {
    const { doc, errors } = await readRole(req.body || {}, null, req.staff)
    if (Object.keys(errors).length) return bad(res, Object.values(errors)[0], 400, errors)
    const role = await StaffRole.create(doc)
    res.status(201).json({ success: true, message: `Role "${role.name}" created`, data: toRoleResponse(role.toObject()) })
  } catch (error) {
    if (error?.code === 11000) return bad(res, 'A role with this name already exists', 409, { name: 'Already exists' })
    next(error)
  }
}

/** PUT /api/admin/roles/:id */
export async function updateRole(req, res, next) {
  try {
    const role = await findByIdOrCode(StaffRole, 'roleId', req.params.id)
    if (!role) return bad(res, 'Role not found', 404)
    const { doc, errors } = await readRole(req.body || {}, role, req.staff)
    if (Object.keys(errors).length) return bad(res, Object.values(errors)[0], 400, errors)
    role.set(doc)
    await role.save()

    // staff on this role follow it (customised staff keep their own list)
    let synced = 0
    if (doc.permissions) {
      const r = await Staff.updateMany({ role: role._id, customPermissions: { $ne: true }, isOwner: { $ne: true } }, { $set: { permissions: role.permissions } })
      synced = r.modifiedCount
    }
    const counts = await staffCounts()
    res.json({
      success: true,
      message: synced ? `Role "${role.name}" updated — ${synced} staff permission(s) updated` : `Role "${role.name}" updated`,
      data: toRoleResponse(role.toObject(), counts),
    })
  } catch (error) {
    if (error?.code === 11000) return bad(res, 'A role with this name already exists', 409, { name: 'Already exists' })
    next(error)
  }
}

/** DELETE /api/admin/roles/:id */
export async function deleteRole(req, res, next) {
  try {
    const role = await findByIdOrCode(StaffRole, 'roleId', req.params.id)
    if (!role) return bad(res, 'Role not found', 404)
    const inUse = await Staff.countDocuments({ role: role._id })
    if (inUse) return bad(res, `${inUse} staff member(s) use "${role.name}". Move them to another role first.`, 409)
    await role.deleteOne()
    res.json({ success: true, message: `Role "${role.name}" deleted` })
  } catch (error) {
    next(error)
  }
}
