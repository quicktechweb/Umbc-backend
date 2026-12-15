import { Router } from 'express'
import { protectStaff, requirePermission } from '../middleware/staffAuth.js'
import rateLimit from '../utils/rateLimit.js'
import { changeMyPassword, staffLogin, staffMe } from '../controllers/staffAuthController.js'
import { createStaff, deleteStaff, getStaff, getStaffOptions, listStaff, updateStaff } from '../controllers/staffController.js'
import { createRole, deleteRole, getRole, listRoles, updateRole } from '../controllers/staffRoleController.js'
import { createDepartment, deleteDepartment, listDepartments, updateDepartment } from '../controllers/departmentController.js'
import {
  getSalarySheet,
  getStaffSalaryHistory,
  payAllSalaries,
  paySalary,
  resetPayrollRow,
  savePayrollRow,
  undoSalaryPayment,
} from '../controllers/payrollController.js'

/**
 * Superadmin › Users & Employees (mounted at /api/admin)
 * Every route needs a staff login; each page needs its permission
 * ("users" for the whole section, or the page key) — the Super Admin has all.
 */
const router = Router()

// ── sign-in
router.post('/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: 'Too many sign-in attempts, try again in 15 minutes' }), staffLogin)
router.get('/auth/me', protectStaff, staffMe)
router.post('/auth/change-password', protectStaff, changeMyPassword)

// ── Staff Accounts
const staffPerm = requirePermission('usr:staff')
router.get('/staff/options', protectStaff, requirePermission('usr:staff', 'usr:departments', 'usr:salary-sheet'), getStaffOptions)
router.get('/staff', protectStaff, requirePermission('usr:staff', 'usr:departments'), listStaff)
router.get('/staff/:id', protectStaff, staffPerm, getStaff)
router.post('/staff', protectStaff, staffPerm, createStaff)
router.put('/staff/:id', protectStaff, staffPerm, updateStaff)
router.delete('/staff/:id', protectStaff, staffPerm, deleteStaff)

// ── Roles & Permissions
const rolePerm = requirePermission('usr:roles')
router.get('/roles', protectStaff, requirePermission('usr:roles', 'usr:staff'), listRoles)
router.get('/roles/:id', protectStaff, rolePerm, getRole)
router.post('/roles', protectStaff, rolePerm, createRole)
router.put('/roles/:id', protectStaff, rolePerm, updateRole)
router.delete('/roles/:id', protectStaff, rolePerm, deleteRole)

// ── Departments
const deptPerm = requirePermission('usr:departments')
router.get('/departments', protectStaff, requirePermission('usr:departments', 'usr:staff', 'usr:salary-sheet'), listDepartments)
router.post('/departments', protectStaff, deptPerm, createDepartment)
router.put('/departments/:id', protectStaff, deptPerm, updateDepartment)
router.delete('/departments/:id', protectStaff, deptPerm, deleteDepartment)

// ── Salary Sheet
const payPerm = requirePermission('usr:salary-sheet')
router.get('/payroll', protectStaff, payPerm, getSalarySheet)
router.post('/payroll/pay-all', protectStaff, payPerm, payAllSalaries)
router.get('/payroll/staff/:staffId', protectStaff, requirePermission('usr:salary-sheet', 'usr:staff'), getStaffSalaryHistory)
router.put('/payroll/:staffId/:month', protectStaff, payPerm, savePayrollRow)
router.post('/payroll/:staffId/:month/pay', protectStaff, payPerm, paySalary)
router.post('/payroll/:staffId/:month/undo', protectStaff, payPerm, undoSalaryPayment)
router.delete('/payroll/:staffId/:month', protectStaff, payPerm, resetPayrollRow)

export default router
