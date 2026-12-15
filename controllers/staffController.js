import Staff, { EMPLOYMENT_TYPES, STAFF_STATUSES } from '../models/Staff.js'
import StaffRole from '../models/StaffRole.js'
import Department from '../models/Department.js'
import Payroll from '../models/Payroll.js'
import { buildPaginationMeta, escapeRegex, getPagination } from '../utils/pagination.js'
import { bad, findByIdOrCode, permissionsNotAllowed, readPermissions, round2, text } from './hrShared.js'

/**
 * Users & Employees › Staff Accounts
 *
 *   GET    /api/admin/staff?search&department&role&status&access=login|none&page&limit
 *   GET    /api/admin/staff/options          departments + roles + statuses (form dropdowns)
 *   GET    /api/admin/staff/:id
 *   POST   /api/admin/staff                  create (employee + optional login)
 *   PUT    /api/admin/staff/:id              edit (password optional = keep)
 *   DELETE /api/admin/staff/:id              only when no salary was paid (else set Inactive)
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^\+?[0-9\s-]{6,20}$/

const populate = (q) =>
  q.populate('department', 'departmentId name').populate('role', 'roleId name permissions color')

export function toStaffResponse(s) {
  const o = typeof s.toObject === 'function' ? s.toObject() : s
  const dept = o.department && typeof o.department === 'object' ? o.department : null
  const role = o.role && typeof o.role === 'object' ? o.role : null
  return {
    _id: o._id,
    staffId: o.staffId,
    name: o.name,
    email: o.email,
    phone: o.phone,
    photo: o.photo,
    designation: o.designation,
    department: dept ? { _id: dept._id, departmentId: dept.departmentId, name: dept.name } : null,
    employmentType: o.employmentType,
    joinDate: o.joinDate,
    salary: round2(o.salary),
    address: o.address,
    nid: o.nid,
    emergencyContact: o.emergencyContact,
    note: o.note,
    status: o.status,
    isOwner: Boolean(o.isOwner),
    loginAccess: Boolean(o.isOwner || o.loginAccess),
    role: role ? { _id: role._id, roleId: role.roleId, name: role.name, color: role.color } : null,
    permissions: o.isOwner ? ['all'] : o.permissions || [],
    customPermissions: Boolean(o.customPermissions),
    lastLoginAt: o.lastLoginAt,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  }
}

/** Validate & build the fields from the request. */
async function readStaff(body, existing, actor) {
  const errors = {}
  const doc = {}
  const has = (k) => body[k] !== undefined

  if (!existing || has('name')) {
    doc.name = text(body.name, 80)
    if (doc.name.length < 2) errors.name = 'Full name is required'
  }
  if (!existing || has('email')) {
    doc.email = text(body.email, 120).toLowerCase()
    if (!EMAIL_RE.test(doc.email)) errors.email = 'Enter a valid email'
    else if (await Staff.exists({ email: doc.email, ...(existing ? { _id: { $ne: existing._id } } : {}) })) {
      errors.email = 'Another staff member already uses this email'
    }
  }
  if (has('phone')) {
    doc.phone = text(body.phone, 20)
    if (doc.phone && !PHONE_RE.test(doc.phone)) errors.phone = 'Enter a valid phone number'
  }
  for (const [k, max] of [['photo', 500], ['designation', 80], ['address', 300], ['nid', 30], ['emergencyContact', 120], ['note', 500]]) {
    if (has(k)) doc[k] = text(body[k], max)
  }
  if (has('department')) {
    if (!body.department) doc.department = null
    else {
      const dept = await findByIdOrCode(Department, 'departmentId', body.department)
      if (!dept) errors.department = 'Department not found'
      else if (dept.status !== 'Active' && String(dept._id) !== String(existing?.department?._id ?? existing?.department)) {
        errors.department = `Department "${dept.name}" is inactive`
      } else doc.department = dept._id
    }
  }
  if (has('employmentType')) {
    if (!EMPLOYMENT_TYPES.includes(body.employmentType)) errors.employmentType = 'Invalid employment type'
    else doc.employmentType = body.employmentType
  }
  if (has('joinDate')) {
    if (!body.joinDate) doc.joinDate = null
    else {
      const d = new Date(body.joinDate)
      if (Number.isNaN(d.getTime())) errors.joinDate = 'Invalid date'
      else doc.joinDate = d
    }
  }
  if (has('salary')) {
    const salary = Number(body.salary)
    if (!Number.isFinite(salary) || salary < 0 || salary > 10_000_000) errors.salary = 'Enter a valid monthly salary'
    else doc.salary = round2(salary)
  }
  if (has('status')) {
    if (!STAFF_STATUSES.includes(body.status)) errors.status = 'Invalid status'
    else doc.status = body.status
  }

  // ── login access, role & permissions
  if (existing?.isOwner) {
    // the Super Admin always keeps full access
    if (has('status') && doc.status === 'Inactive') errors.status = "The Super Admin can't be set Inactive"
    if (has('password')) {
      const pw = String(body.password || '')
      if (pw && pw.length < 6) errors.password = 'At least 6 characters'
      else if (pw) doc.password = pw
    }
    return { doc, errors }
  }

  const loginAccess = has('loginAccess') ? body.loginAccess === true || body.loginAccess === 'true' : existing ? existing.loginAccess : true
  doc.loginAccess = loginAccess

  let role = null
  if (has('role') && body.role) {
    role = await findByIdOrCode(StaffRole, 'roleId', body.role)
    if (!role) errors.role = 'Role not found'
    else doc.role = role._id
  } else if (has('role')) doc.role = null
  else if (existing?.role) role = await StaffRole.findById(existing.role?._id ?? existing.role)

  if (loginAccess && !role && !errors.role) errors.role = 'Choose a role for login access'

  const custom = has('customPermissions') ? body.customPermissions === true || body.customPermissions === 'true' : existing?.customPermissions || false
  doc.customPermissions = custom
  if (custom) {
    const perms = has('permissions') ? readPermissions(body.permissions) : existing?.permissions || []
    const denied = permissionsNotAllowed(actor, perms)
    if (denied.length) errors.permissions = `You can't give permissions you don't have (${denied.length})`
    doc.permissions = perms
  } else if (role) {
    doc.permissions = role.permissions
  } else if (!loginAccess) {
    doc.permissions = []
  }
  if (role && !custom) {
    const denied = permissionsNotAllowed(actor, role.permissions)
    if (denied.length && String(role._id) !== String(existing?.role?._id ?? existing?.role)) {
      errors.role = "This role has permissions you don't have"
    }
  }

  const pw = has('password') ? String(body.password || '') : ''
  if (pw && pw.length < 6) errors.password = 'At least 6 characters'
  else if (pw) doc.password = pw
  else if (loginAccess && !existing?.loginAccess && !existing?.hasPassword) {
    errors.password = 'Set a password for login access'
  }
  return { doc, errors }
}

/** GET /api/admin/staff */
export async function listStaff(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query, { defaultLimit: 20, maxLimit: 100 })
    const filter = {}
    const search = text(req.query.search, 80)
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [{ name: rx }, { email: rx }, { phone: rx }, { staffId: rx }, { designation: rx }]
    }
    if (req.query.department) {
      const d = await findByIdOrCode(Department, 'departmentId', req.query.department)
      filter.department = d ? d._id : null
    }
    if (req.query.role) {
      const r = await findByIdOrCode(StaffRole, 'roleId', req.query.role)
      filter.role = r ? r._id : null
    }
    if (STAFF_STATUSES.includes(req.query.status)) filter.status = req.query.status
    if (req.query.access === 'login') filter.$and = [{ $or: [{ loginAccess: true }, { isOwner: true }] }]
    if (req.query.access === 'none') {
      filter.loginAccess = false
      filter.isOwner = { $ne: true }
    }

    const [rows, totalItems, stats] = await Promise.all([
      populate(Staff.find(filter).sort({ isOwner: -1, createdAt: -1 }).skip(skip).limit(limit)).lean(),
      Staff.countDocuments(filter),
      Staff.aggregate([
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } },
            onLeave: { $sum: { $cond: [{ $eq: ['$status', 'On Leave'] }, 1, 0] } },
            inactive: { $sum: { $cond: [{ $eq: ['$status', 'Inactive'] }, 1, 0] } },
            withLogin: { $sum: { $cond: [{ $or: ['$loginAccess', '$isOwner'] }, 1, 0] } },
            monthlySalary: { $sum: { $cond: [{ $ne: ['$status', 'Inactive'] }, '$salary', 0] } },
          },
        },
      ]),
    ])
    const s = stats[0] || {}
    res.json({
      success: true,
      data: rows.map(toStaffResponse),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      summary: {
        total: s.total || 0,
        active: s.active || 0,
        onLeave: s.onLeave || 0,
        inactive: s.inactive || 0,
        withLogin: s.withLogin || 0,
        monthlySalary: round2(s.monthlySalary),
      },
    })
  } catch (error) {
    next(error)
  }
}

/** GET /api/admin/staff/options */
export async function getStaffOptions(req, res, next) {
  try {
    const [departments, roles] = await Promise.all([
      Department.find().sort({ name: 1 }).select('departmentId name status').lean(),
      StaffRole.find().sort({ name: 1 }).select('roleId name permissions color').lean(),
    ])
    res.json({ success: true, data: { departments, roles, statuses: STAFF_STATUSES, employmentTypes: EMPLOYMENT_TYPES } })
  } catch (error) {
    next(error)
  }
}

/** GET /api/admin/staff/:id */
export async function getStaff(req, res, next) {
  try {
    const staff = await findByIdOrCode(Staff, 'staffId', req.params.id, populate)
    if (!staff) return bad(res, 'Staff member not found', 404)
    const payrolls = await Payroll.find({ staff: staff._id }).sort({ month: -1 }).limit(12).lean()
    res.json({
      success: true,
      data: {
        ...toStaffResponse(staff),
        salaryHistory: payrolls.map((p) => ({
          payrollId: p.payrollId,
          month: p.month,
          netPay: p.netPay,
          status: p.status,
          paidAt: p.paidAt,
          accountName: p.accountName,
        })),
      },
    })
  } catch (error) {
    next(error)
  }
}

/** POST /api/admin/staff */
export async function createStaff(req, res, next) {
  try {
    const { doc, errors } = await readStaff(req.body || {}, null, req.staff)
    if (Object.keys(errors).length) return bad(res, Object.values(errors)[0], 400, errors)
    const created = await Staff.create(doc)
    const staff = await populate(Staff.findById(created._id))
    res.status(201).json({ success: true, message: `${staff.name} added (${staff.staffId})`, data: toStaffResponse(staff) })
  } catch (error) {
    if (error?.code === 11000) return bad(res, 'Another staff member already uses this email', 409, { email: 'Already used' })
    next(error)
  }
}

/** PUT /api/admin/staff/:id */
export async function updateStaff(req, res, next) {
  try {
    const staff = await Staff.findOne(
      /^STF-/i.test(req.params.id) ? { staffId: req.params.id.toUpperCase() } : { _id: req.params.id },
    ).select('+password')
    if (!staff) return bad(res, 'Staff member not found', 404)
    if (staff.isOwner && !req.staff.isOwner) return bad(res, 'Only the Super Admin can edit the Super Admin', 403)

    const existing = staff.toObject()
    existing.hasPassword = Boolean(staff.password)
    const { doc, errors } = await readStaff(req.body || {}, existing, req.staff)
    if (Object.keys(errors).length) return bad(res, Object.values(errors)[0], 400, errors)

    // sign this person out everywhere when their access changes
    const accessChanged =
      doc.password ||
      (doc.loginAccess !== undefined && doc.loginAccess !== staff.loginAccess) ||
      (doc.status === 'Inactive' && staff.status !== 'Inactive')
    staff.set(doc)
    if (accessChanged) staff.tokenVersion = (staff.tokenVersion || 0) + 1
    await staff.save()

    const fresh = await populate(Staff.findById(staff._id))
    res.json({ success: true, message: `${staff.name} updated`, data: toStaffResponse(fresh) })
  } catch (error) {
    if (error?.code === 11000) return bad(res, 'Another staff member already uses this email', 409, { email: 'Already used' })
    next(error)
  }
}

/** DELETE /api/admin/staff/:id */
export async function deleteStaff(req, res, next) {
  try {
    const staff = await findByIdOrCode(Staff, 'staffId', req.params.id)
    if (!staff) return bad(res, 'Staff member not found', 404)
    if (staff.isOwner) return bad(res, "The Super Admin can't be deleted", 409)
    if (String(staff._id) === String(req.staff._id)) return bad(res, "You can't delete your own account", 409)
    const paid = await Payroll.countDocuments({ staff: staff._id, status: 'Paid' })
    if (paid) return bad(res, `${staff.name} has ${paid} paid salary record(s). Set the status to Inactive instead.`, 409)

    await Payroll.deleteMany({ staff: staff._id })
    await Department.updateMany({ head: staff._id }, { $set: { head: null } })
    await staff.deleteOne()
    res.json({ success: true, message: `${staff.name} deleted` })
  } catch (error) {
    next(error)
  }
}
