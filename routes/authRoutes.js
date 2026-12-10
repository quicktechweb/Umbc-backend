import { Router } from 'express'
import {
  login,
  register,
  getMe,
  issueBranchPosToken,
} from '../controllers/authController.js'
import { protect, authorize } from '../middleware/authMiddleware.js'

const router = Router()

router.post('/login', login)
router.post('/register', register)
router.get('/me', protect, getMe)
router.post('/pos-sso/:branchId', protect, authorize('superadmin'), issueBranchPosToken)

export default router
