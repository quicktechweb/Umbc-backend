import Branch from '../models/Branch.js'
import BranchStock from '../models/BranchStock.js'
import SaleOrder from '../models/SaleOrder.js'
import Expense from '../models/Expense.js'
import Investor from '../models/Investor.js'

export async function getExecutiveSummary(req, res, next) {
  try {
    const branchFilter = req.branchScope ? { _id: req.branchScope } : {}
    const scopedFilter = req.branchScope ? { branchId: req.branchScope } : {}

    const [branches, orders, stockRows, expenses, investors] = await Promise.all([
      Branch.find(branchFilter),
      SaleOrder.find(scopedFilter),
      BranchStock.find(scopedFilter).populate('productId', 'purchasePrice sellingPrice'),
      Expense.find(req.branchScope ? { scope: 'branch', branchId: req.branchScope } : {}),
      Investor.find(),
    ])

    const deliveredOrders = orders.filter((o) => o.status === 'Delivered')
    const deliveredSales = deliveredOrders.reduce((s, o) => s + o.totalAmount, 0)
    const grossProfit = deliveredOrders.reduce(
      (sum, o) =>
        sum +
        o.items.reduce((iSum, item) => iSum + (item.sellingPrice - item.purchasePrice) * item.qty, 0),
      0,
    )
    const totalExpenses = expenses.reduce((s, e) => s + e.amount, 0)
    const stockUnits = stockRows.reduce((s, r) => s + r.qty, 0)
    const stockValue = stockRows.reduce(
      (s, r) => s + r.qty * (r.productId?.purchasePrice || 0),
      0,
    )
    const totalInvested = investors.reduce((s, i) => s + i.investedAmount, 0)

    res.json({
      success: true,
      data: {
        branchCount: branches.length,
        totalOrders: orders.length,
        deliveredSales,
        grossProfit,
        totalExpenses,
        netProfit: grossProfit - totalExpenses,
        stockUnits,
        stockValue,
        totalInvested,
        investorCount: investors.length,
      },
    })
  } catch (error) {
    next(error)
  }
}
