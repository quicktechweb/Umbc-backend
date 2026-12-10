import { Router } from 'express'
import {
  getBranches,
  getBranchById,
  createBranchWithAccount,
  updateBranch,
  toggleBranchStatus,
} from '../controllers/branchController.js'
import { protect, authorize, resolveBranchScope } from '../middleware/authMiddleware.js'

const router = Router()

router.use(protect)

router.get('/', resolveBranchScope, getBranches)
router.get('/:id', getBranchById)
router.post('/', authorize('superadmin'), createBranchWithAccount)
router.put('/:id', authorize('superadmin'), updateBranch)
router.patch('/:id/toggle-status', authorize('superadmin'), toggleBranchStatus)

export default router
