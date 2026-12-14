import { Router } from 'express'
import {
  bulkUpdateOrderStatus,
  deleteAdminOrder,
  getAdminOrderById,
  getAdminOrders,
  getCustomerWiseReport,
  getOrderCounts,
  updateAdminOrderStatus,
  updateOrderNote,
  updateOrderPayment,
} from '../controllers/adminOrderController.js'
import { getBrandWiseReport } from '../controllers/brandReportController.js'

const router = Router()

// Superadmin › Order Reports — every endpoint takes ?from=YYYY-MM-DD&to=YYYY-MM-DD
router.get('/', getAdminOrders) // ?view=all|today|pending|…&search&paymentStatus&paymentMethod&delivery&page&limit
router.get('/counts', getOrderCounts) // sidebar badges
router.get('/reports/customer-wise', getCustomerWiseReport)
router.get('/reports/brand-wise', getBrandWiseReport)
router.patch('/bulk-status', bulkUpdateOrderStatus)
router.get('/:id', getAdminOrderById) // :id = ORD-100001 or Mongo _id
router.patch('/:id/status', updateAdminOrderStatus)
router.patch('/:id/payment', updateOrderPayment)
router.patch('/:id/note', updateOrderNote)
router.delete('/:id', deleteAdminOrder)

export default router
