import Investor from '../models/Investor.js'
import SegmentConfig from '../models/SegmentConfig.js'
import SaleOrder from '../models/SaleOrder.js'
import Expense from '../models/Expense.js'

const DEFAULT_SEGMENTS = [
  { key: 'investors', label: 'Branch Investors', pct: 49, sortOrder: 1 },
  { key: 'founders', label: "Founders' Council", pct: 35, sortOrder: 2 },
  { key: 'entrepreneurs', label: 'Entrepreneurs', pct: 5, sortOrder: 3 },
  { key: 'umbc_fund', label: 'UMBC Reserve Fund', pct: 11, sortOrder: 4 },
]

export async function getInvestors(req, res, next) {
  try {
    const investors = await Investor.find().sort({ createdAt: -1 })
    res.json({ success: true, count: investors.length, data: investors })
  } catch (error) {
    next(error)
  }
}

export async function createInvestor(req, res, next) {
  try {
    const count = await Investor.countDocuments()
    const memberId = req.body.memberId || `MEM-${101 + count}`
    const investor = await Investor.create({ ...req.body, memberId })
    res.status(201).json({ success: true, data: investor })
  } catch (error) {
    next(error)
  }
}

export async function recordWithdrawal(req, res, next) {
  try {
    const { amount, method } = req.body
    const investor = await Investor.findById(req.params.id)
    if (!investor) {
      return res.status(404).json({ success: false, message: 'Investor not found' })
    }
    const amt = Number(amount)
    if (!amt || amt <= 0) {
      return res.status(400).json({ success: false, message: 'Positive withdrawal amount required' })
    }
    investor.withdrawnAmount += amt
    investor.withdrawals.push({ amount: amt, method: method || 'Bank Transfer' })
    await investor.save()
    res.json({ success: true, data: investor })
  } catch (error) {
    next(error)
  }
}

export async function getSegments(req, res, next) {
  try {
    let segments = await SegmentConfig.find().sort({ sortOrder: 1 })
    if (segments.length === 0) {
      segments = await SegmentConfig.insertMany(DEFAULT_SEGMENTS)
    }
    res.json({ success: true, data: segments })
  } catch (error) {
    next(error)
  }
}

export async function saveSegments(req, res, next) {
  try {
    const { segments } = req.body
    if (!Array.isArray(segments) || segments.length === 0) {
      return res.status(400).json({ success: false, message: 'segments array is required' })
    }
    const totalPct = segments.reduce((sum, s) => sum + Number(s.pct || 0), 0)
    if (Math.round(totalPct) !== 100) {
      return res.status(400).json({ success: false, message: 'Total share percentage must equal 100%' })
    }
    await SegmentConfig.deleteMany({})
    const created = await SegmentConfig.insertMany(
      segments.map((s, idx) => ({
        key: s.key,
        label: s.label,
        pct: Number(s.pct),
        sortOrder: idx + 1,
      })),
    )
    res.json({ success: true, data: created })
  } catch (error) {
    next(error)
  }
}

export async function getProfitDistribution(req, res, next) {
  try {
    const [orders, expenses, segments, investors] = await Promise.all([
      SaleOrder.find({ status: 'Delivered' }),
      Expense.find(),
      SegmentConfig.find().sort({ sortOrder: 1 }),
      Investor.find(),
    ])

    const grossProfit = orders.reduce(
      (sum, o) =>
        sum +
        o.items.reduce(
          (iSum, item) => iSum + (item.sellingPrice - item.purchasePrice) * item.qty,
          0,
        ),
      0,
    )
    const branchExpense = expenses
      .filter((e) => e.scope === 'branch')
      .reduce((s, e) => s + e.amount, 0)
    const umbcExpense = expenses
      .filter((e) => e.scope === 'umbc')
      .reduce((s, e) => s + e.amount, 0)

    const netProfit = grossProfit - branchExpense - umbcExpense
    const distributable = Math.max(0, netProfit)

    const activeSegments = segments.length > 0 ? segments : DEFAULT_SEGMENTS
    const breakdown = activeSegments.map((seg) => {
      const members = investors.filter((m) => m.segmentKey === seg.key)
      const pool = (distributable * seg.pct) / 100
      return {
        key: seg.key,
        label: seg.label,
        pct: seg.pct,
        memberCount: members.length,
        pool,
        perMemberShare: members.length > 0 ? pool / members.length : 0,
      }
    })

    res.json({
      success: true,
      data: { grossProfit, branchExpense, umbcExpense, netProfit, distributable, breakdown },
    })
  } catch (error) {
    next(error)
  }
}
