import { Router } from 'express'
import {
  getInvestors,
  createInvestor,
  recordWithdrawal,
  getSegments,
  saveSegments,
  getProfitDistribution,
} from '../controllers/investorController.js'
import { protect, authorize } from '../middleware/authMiddleware.js'

const router = Router()

router.use(protect, authorize('superadmin'))

router.get('/', getInvestors)
router.post('/', createInvestor)
router.post('/:id/withdrawals', recordWithdrawal)
router.get('/segments', getSegments)
router.put('/segments', saveSegments)
router.get('/distribution', getProfitDistribution)

export default router
