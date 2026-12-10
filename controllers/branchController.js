import Branch from '../models/Branch.js'
import User from '../models/User.js'
import BranchStock from '../models/BranchStock.js'
import SaleOrder from '../models/SaleOrder.js'
import Expense from '../models/Expense.js'

export async function getBranches(req, res, next) {
  try {
    const filter = req.branchScope ? { _id: req.branchScope } : {}
    const branches = await Branch.find(filter).sort({ createdAt: -1 })
    res.json({ success: true, count: branches.length, data: branches })
  } catch (error) {
    next(error)
  }
}

export async function getBranchById(req, res, next) {
  try {
    const branch = await Branch.findById(req.params.id)
    if (!branch) {
      return res.status(404).json({ success: false, message: 'Branch not found' })
    }

    const [stock, sales, expenses] = await Promise.all([
      BranchStock.find({ branchId: branch._id }).populate('productId'),
      SaleOrder.find({ branchId: branch._id }).sort({ createdAt: -1 }).limit(100),
      Expense.find({ scope: 'branch', branchId: branch._id }).sort({ date: -1 }),
    ])

    res.json({
      success: true,
      data: { branch, stock, sales, expenses },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * SuperAdmin creates a new Branch AND opens its dedicated login User account.
 */
export async function createBranchWithAccount(req, res, next) {
  try {
    const {
      code,
      name,
      branchType,
      manager,
      phone,
      location,
      registerCode,
      accountEmail,
      accountPassword,
      accountRole,
      staffCount,
      maxInvestors,
    } = req.body

    if (!name || !accountEmail || !accountPassword) {
      return res.status(400).json({
        success: false,
        message: 'Branch name, account email, and account password are required',
      })
    }

    const normalizedEmail = accountEmail.toLowerCase().trim()
    const existingUser = await User.findOne({ email: normalizedEmail })
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this branch email already exists',
      })
    }

    const branchCount = await Branch.countDocuments()
    const padded = String(branchCount + 1).padStart(2, '0')
    const branchCode = (code || `BR-${padded}`).toUpperCase().trim()

    const branch = await Branch.create({
      code: branchCode,
      name: name.trim(),
      branchType: branchType || 'Community Pharmacy',
      manager: manager || 'Branch Manager',
      phone: phone || '',
      location: location || '',
      registerCode: (registerCode || `REG-${padded}`).toUpperCase().trim(),
      accountEmail: normalizedEmail,
      accountRole: accountRole || 'Branch Admin',
      staffCount: Number(staffCount) || 6,
      maxInvestors: Number(maxInvestors) || 10,
    })

    const ownerUser = await User.create({
      name: manager || `${name.trim()} Admin`,
      email: normalizedEmail,
      password: accountPassword,
      role: 'branch_admin',
      roleLabel: accountRole || 'Branch Admin',
      branchId: branch._id,
      phone: phone || '',
    })

    branch.ownerUserId = ownerUser._id
    await branch.save()

    res.status(201).json({
      success: true,
      message: 'Branch & account created successfully',
      data: branch,
    })
  } catch (error) {
    next(error)
  }
}

export async function updateBranch(req, res, next) {
  try {
    const branch = await Branch.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
      runValidators: true,
    })
    if (!branch) {
      return res.status(404).json({ success: false, message: 'Branch not found' })
    }
    res.json({ success: true, data: branch })
  } catch (error) {
    next(error)
  }
}

export async function toggleBranchStatus(req, res, next) {
  try {
    const branch = await Branch.findById(req.params.id)
    if (!branch) {
      return res.status(404).json({ success: false, message: 'Branch not found' })
    }
    branch.status = branch.status === 'Active' ? 'Inactive' : 'Active'
    await branch.save()
    res.json({ success: true, data: branch })
  } catch (error) {
    next(error)
  }
}
