import Expense from '../models/Expense.js'

export async function getExpenses(req, res, next) {
  try {
    const { scope } = req.query
    const filter = {}
    if (scope) filter.scope = scope
    if (req.branchScope) {
      filter.scope = 'branch'
      filter.branchId = req.branchScope
    }

    const expenses = await Expense.find(filter)
      .populate('branchId', 'code name')
      .sort({ date: -1 })
    res.json({ success: true, count: expenses.length, data: expenses })
  } catch (error) {
    next(error)
  }
}

export async function createExpense(req, res, next) {
  try {
    const scope = req.branchScope ? 'branch' : req.body.scope || 'branch'
    const branchId = scope === 'branch' ? req.branchScope || req.body.branchId : null

    const expense = await Expense.create({
      ...req.body,
      scope,
      branchId,
      createdBy: req.user?._id || null,
    })
    res.status(201).json({ success: true, data: expense })
  } catch (error) {
    next(error)
  }
}

export async function deleteExpense(req, res, next) {
  try {
    const expense = await Expense.findByIdAndDelete(req.params.id)
    if (!expense) {
      return res.status(404).json({ success: false, message: 'Expense not found' })
    }
    res.json({ success: true, message: 'Expense deleted' })
  } catch (error) {
    next(error)
  }
}
