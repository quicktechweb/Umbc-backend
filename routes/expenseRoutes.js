import { Router } from 'express'
import {
  getExpenses,
  createExpense,
  deleteExpense,
} from '../controllers/expenseController.js'
import { protect, resolveBranchScope } from '../middleware/authMiddleware.js'

const router = Router()

router.use(protect, resolveBranchScope)

router.get('/', getExpenses)
router.post('/', createExpense)
router.delete('/:id', deleteExpense)

export default router
