import { Router } from 'express'
import { getExecutiveSummary } from '../controllers/dashboardController.js'
import { protect, resolveBranchScope } from '../middleware/authMiddleware.js'

const router = Router()

router.use(protect, resolveBranchScope)
router.get('/summary', getExecutiveSummary)

export default router
