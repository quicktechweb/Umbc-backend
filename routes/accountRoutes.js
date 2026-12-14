import { Router } from 'express'
import {
  addOtherIncome,
  adjustBalance,
  createPaymentAccount,
  deletePaymentAccount,
  deleteTransaction,
  getAccountOptions,
  getDailyCashFlow,
  getPaymentAccounts,
  getTransactions,
  transferFunds,
  updatePaymentAccount,
} from '../controllers/accountsController.js'
import {
  createAccountExpense,
  createExpenseCategory,
  deleteAccountExpense,
  deleteExpenseCategory,
  getAccountExpense,
  getAccountExpenses,
  getExpenseCategories,
  updateAccountExpense,
  updateExpenseCategory,
} from '../controllers/accountExpenseController.js'
import { getBkashLogs, getRevenue } from '../controllers/financeReportController.js'

/**
 * /api/accounts — Accounts section of the superadmin
 * (Cash Flow, Add Expense, Expense List, Expense Categories, Revenue, Payment Accounts, bKash Logs).
 * NOTE: like the other superadmin routes these are not behind auth yet.
 */
const router = Router()

router.get('/options', getAccountOptions)

// Payment accounts
router.get('/payment-accounts', getPaymentAccounts)
router.post('/payment-accounts', createPaymentAccount)
router.put('/payment-accounts/:id', updatePaymentAccount)
router.delete('/payment-accounts/:id', deletePaymentAccount)
router.post('/payment-accounts/:id/adjust', adjustBalance)
router.post('/transfer', transferFunds)
router.post('/income', addOtherIncome)

// Cash Flow (money ledger)
router.get('/transactions', getTransactions) // ?from&to&account&direction&category&search&page&limit
router.get('/transactions/daily', getDailyCashFlow)
router.delete('/transactions/:id', deleteTransaction)

// Expenses
router.get('/expense-categories', getExpenseCategories)
router.post('/expense-categories', createExpenseCategory)
router.put('/expense-categories/:id', updateExpenseCategory)
router.delete('/expense-categories/:id', deleteExpenseCategory)
router.get('/expenses', getAccountExpenses)
router.post('/expenses', createAccountExpense)
router.get('/expenses/:id', getAccountExpense)
router.put('/expenses/:id', updateAccountExpense)
router.delete('/expenses/:id', deleteAccountExpense)

// Reports
router.get('/revenue', getRevenue) // ?from&to — day-by-day profit & loss
router.get('/bkash-logs', getBkashLogs) // ?provider&from&to&status&flag&search&page&limit

export default router
