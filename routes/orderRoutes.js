import { Router } from 'express'
import {
  getOrders,
  createOrder,
  updateOrderStatus,
} from '../controllers/orderController.js'
import { protect, resolveBranchScope } from '../middleware/authMiddleware.js'

const router = Router()

router.use(protect, resolveBranchScope)

router.get('/', getOrders)
router.post('/', createOrder)
router.patch('/:id/status', updateOrderStatus)

export default router
