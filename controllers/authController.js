import jwt from 'jsonwebtoken'
import User from '../models/User.js'
import Branch from '../models/Branch.js'

function signToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET || 'umbc_dev_secret', {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  })
}

export async function login(req, res, next) {
  try {
    const { email, password } = req.body
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required' })
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() }).populate(
      'branchId',
      'code name registerCode',
    )
    if (!user || !(await user.matchPassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' })
    }
    if (!user.isActive) {
      return res.status(403).json({ success: false, message: 'Account is suspended' })
    }

    const token = signToken({ id: user._id, role: user.role, branchId: user.branchId?._id || null })
    res.json({
      success: true,
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        roleLabel: user.roleLabel,
        branch: user.branchId,
        permissions: user.permissions,
      },
    })
  } catch (error) {
    next(error)
  }
}

export async function register(req, res, next) {
  try {
    const { name, email, password, role, roleLabel, branchId, permissions } = req.body
    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Name, email, and password are required' })
    }

    const exists = await User.findOne({ email: email.toLowerCase().trim() })
    if (exists) {
      return res.status(409).json({ success: false, message: 'Email already registered' })
    }

    const user = await User.create({
      name,
      email,
      password,
      role: role || 'cashier',
      roleLabel: roleLabel || 'Cashier',
      branchId: branchId || null,
      permissions: permissions || [],
    })

    const token = signToken({ id: user._id, role: user.role, branchId: user.branchId || null })
    res.status(201).json({
      success: true,
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        roleLabel: user.roleLabel,
        branchId: user.branchId,
      },
    })
  } catch (error) {
    next(error)
  }
}

export async function getMe(req, res) {
  res.json({ success: true, user: req.user })
}

/**
 * Allows SuperAdmin to open any branch's POS terminal with a scoped SSO token.
 */
export async function issueBranchPosToken(req, res, next) {
  try {
    const { branchId } = req.params
    const branch = await Branch.findById(branchId)
    if (!branch) {
      return res.status(404).json({ success: false, message: 'Branch not found' })
    }
    const token = signToken({
      id: req.user._id,
      role: 'superadmin',
      branchId: branch._id,
      impersonatedBranch: branch.code,
    })
    res.json({
      success: true,
      token,
      branch: { id: branch._id, code: branch.code, name: branch.name, registerCode: branch.registerCode },
    })
  } catch (error) {
    next(error)
  }
}
