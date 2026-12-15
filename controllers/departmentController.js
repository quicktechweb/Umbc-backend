import Department from '../models/Department.js'
import Staff from '../models/Staff.js'
import { escapeRegex } from '../utils/pagination.js'
import { bad, findByIdOrCode, round2, text } from './hrShared.js'

/**
 * Users & Employees › Departments
 *
 *   GET    /api/admin/departments?search&status   + staff count, active staff, monthly salary, head
 *   POST   /api/admin/departments                 { name, description, head, status }
 *   PUT    /api/admin/departments/:id
 *   DELETE /api/admin/departments/:id             only when no staff is in it (else set Inactive)
 */

const toDepartmentResponse = (d, stats = {}) => {
  const s = stats[String(d._id)] || {}
  const head = d.head && typeof d.head === 'object' ? d.head : null
  return {
    _id: d._id,
    departmentId: d.departmentId,
    name: d.name,
    description: d.description,
    status: d.status,
    head: head ? { _id: head._id, staffId: head.staffId, name: head.name, designation: head.designation } : null,
    staffCount: s.total || 0,
    activeStaff: s.active || 0,
    monthlySalary: round2(s.salary),
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  }
}

async function departmentStats() {
  const rows = await Staff.aggregate([
    { $match: { department: { $ne: null } } },
    {
      $group: {
        _id: '$department',
        total: { $sum: 1 },
        active: { $sum: { $cond: [{ $eq: ['$status', 'Active'] }, 1, 0] } },
        salary: { $sum: { $cond: [{ $ne: ['$status', 'Inactive'] }, '$salary', 0] } },
      },
    },
  ])
  return Object.fromEntries(rows.map((r) => [String(r._id), r]))
}

async function readDepartment(body, existing) {
  const errors = {}
  const doc = {}
  if (!existing || body.name !== undefined) {
    doc.name = text(body.name, 60)
    if (doc.name.length < 2) errors.name = 'Department name is required'
    else {
      const clash = await Department.findOne({ name: doc.name, ...(existing ? { _id: { $ne: existing._id } } : {}) }).collation({ locale: 'en', strength: 2 })
      if (clash) errors.name = 'A department with this name already exists'
    }
  }
  if (body.description !== undefined) doc.description = text(body.description, 300)
  if (body.status !== undefined) {
    if (!['Active', 'Inactive'].includes(body.status)) errors.status = 'Invalid status'
    else doc.status = body.status
  }
  if (body.head !== undefined) {
    if (!body.head) doc.head = null
    else {
      const head = await findByIdOrCode(Staff, 'staffId', body.head)
      if (!head) errors.head = 'Staff member not found'
      else doc.head = head._id
    }
  }
  return { doc, errors }
}

/** GET /api/admin/departments */
export async function listDepartments(req, res, next) {
  try {
    const filter = {}
    const search = text(req.query.search, 60)
    if (search) filter.$or = [{ name: new RegExp(escapeRegex(search), 'i') }, { departmentId: new RegExp(escapeRegex(search), 'i') }]
    if (['Active', 'Inactive'].includes(req.query.status)) filter.status = req.query.status

    const [rows, stats, unassigned] = await Promise.all([
      Department.find(filter).sort({ name: 1 }).populate('head', 'staffId name designation').lean(),
      departmentStats(),
      Staff.countDocuments({ department: null }),
    ])
    const data = rows.map((d) => toDepartmentResponse(d, stats))
    res.json({
      success: true,
      data,
      summary: {
        departments: data.length,
        active: data.filter((d) => d.status === 'Active').length,
        staff: data.reduce((s, d) => s + d.staffCount, 0),
        monthlySalary: round2(data.reduce((s, d) => s + d.monthlySalary, 0)),
        unassignedStaff: unassigned,
      },
    })
  } catch (error) {
    next(error)
  }
}

/** POST /api/admin/departments */
export async function createDepartment(req, res, next) {
  try {
    const { doc, errors } = await readDepartment(req.body || {}, null)
    if (Object.keys(errors).length) return bad(res, Object.values(errors)[0], 400, errors)
    const dept = await Department.create(doc)
    await dept.populate('head', 'staffId name designation')
    res.status(201).json({ success: true, message: `Department "${dept.name}" created`, data: toDepartmentResponse(dept.toObject()) })
  } catch (error) {
    if (error?.code === 11000) return bad(res, 'A department with this name already exists', 409, { name: 'Already exists' })
    next(error)
  }
}

/** PUT /api/admin/departments/:id */
export async function updateDepartment(req, res, next) {
  try {
    const dept = await findByIdOrCode(Department, 'departmentId', req.params.id)
    if (!dept) return bad(res, 'Department not found', 404)
    const { doc, errors } = await readDepartment(req.body || {}, dept)
    if (Object.keys(errors).length) return bad(res, Object.values(errors)[0], 400, errors)
    dept.set(doc)
    await dept.save()
    await dept.populate('head', 'staffId name designation')
    res.json({ success: true, message: `Department "${dept.name}" updated`, data: toDepartmentResponse(dept.toObject(), await departmentStats()) })
  } catch (error) {
    if (error?.code === 11000) return bad(res, 'A department with this name already exists', 409, { name: 'Already exists' })
    next(error)
  }
}

/** DELETE /api/admin/departments/:id */
export async function deleteDepartment(req, res, next) {
  try {
    const dept = await findByIdOrCode(Department, 'departmentId', req.params.id)
    if (!dept) return bad(res, 'Department not found', 404)
    const inUse = await Staff.countDocuments({ department: dept._id })
    if (inUse) return bad(res, `${inUse} staff member(s) are in "${dept.name}". Move them first, or set the department Inactive.`, 409)
    await dept.deleteOne()
    res.json({ success: true, message: `Department "${dept.name}" deleted` })
  } catch (error) {
    next(error)
  }
}
