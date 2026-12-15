import { Router } from 'express'
import {
  getProfitLossReport,
  getSalesByProductReport,
  getOrderReport,
  getTopSellingReport,
  getReturnsReport,
  getStockReport,
  getPurchaseReport,
  getExpenseReport,
} from '../controllers/reportController.js'

const router = Router()

router.get('/profit-loss', getProfitLossReport)
router.get('/sales-by-product', getSalesByProductReport)
router.get('/order-report', getOrderReport)
router.get('/top-selling', getTopSellingReport)
router.get('/returns', getReturnsReport)
router.get('/stock', getStockReport)
router.get('/purchase-report', getPurchaseReport)
router.get('/expense-report', getExpenseReport)

export default router
