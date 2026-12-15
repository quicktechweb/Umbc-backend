import SaleOrder from '../models/SaleOrder.js'
import CustomerOrder from '../models/CustomerOrder.js'
import { NON_SALE_STATUSES } from '../config/orderOptions.js'
import { computeRevenue } from './financeReportController.js'
import { bdToday, dateRange } from './adminOrderController.js'
import Expense from '../models/Expense.js'
import Product from '../models/Product.js'
import BranchStock from '../models/BranchStock.js'
import Purchase from '../models/Purchase.js'

function resolveDateRange(period = 'month', startDate, endDate) {
  if (startDate || endDate) {
    const start = startDate ? new Date(startDate) : new Date(0)
    const end = endDate ? new Date(endDate) : new Date()
    end.setHours(23, 59, 59, 999)
    return {
      start,
      end,
      label: `${start.toLocaleDateString()} – ${end.toLocaleDateString()}`,
    }
  }

  const now = new Date()
  const end = new Date(now)
  end.setHours(23, 59, 59, 999)

  if (period === 'today') {
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    return { start, end, label: `Today (${now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })})` }
  }

  if (period === 'week') {
    const start = new Date(now)
    start.setDate(start.getDate() - 6)
    start.setHours(0, 0, 0, 0)
    return { start, end, label: 'Last 7 Days' }
  }

  if (period === 'all') {
    return { start: null, end: null, label: 'All Time' }
  }

  // default: current month
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
  return {
    start,
    end,
    label: `Current Month (${now.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })})`,
  }
}

/** period / custom dates → BD calendar days (YYYY-MM-DD) + a label. */
function bdPeriod(period = 'month', startDate, endDate) {
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '')
  const fmt = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
  const today = bdToday()
  if (ymd(startDate) || ymd(endDate)) {
    const from = ymd(startDate)
    const to = ymd(endDate)
    return { from, to, label: `${from ? fmt(from) : 'Start'} – ${to ? fmt(to) : 'Today'}` }
  }
  if (period === 'today') return { from: today, to: today, label: `Today (${fmt(today)})` }
  if (period === 'week') {
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10)
    return { from, to: today, label: 'Last 7 Days' }
  }
  if (period === 'all') return { from: '', to: '', label: 'All Time' }
  const from = `${today.slice(0, 8)}01`
  return { from, to: today, label: `This Month (${new Date(`${from}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })})` }
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100

/**
 * GET /api/reports/profit-loss?period=today|week|month|all&startDate&endDate
 * Income statement from app orders — same numbers as Accounts › Revenue:
 *   Gross product sales (original price) − Order discount + Delivery income − Sales returns = Net sales
 *   Net sales − Product cost (COGS) = Gross profit;  Gross profit − Expenses = Net profit
 * A sale counts on its delivery day; VAT is shown apart (owed to the government).
 */
export async function getProfitLossReport(req, res, next) {
  try {
    const { period = 'month', startDate, endDate } = req.query
    const { from, to, label } = bdPeriod(period, startDate, endDate)
    const { totals: t, expenseBreakdown, warnings } = await computeRevenue(from, to)

    res.json({
      success: true,
      data: {
        period,
        label,
        from,
        to,
        orders: t.deliveries,
        pieces: t.units,
        returns: t.returns,
        productSales: t.productSales,
        discounts: t.orderDiscount,
        deliveryIncome: t.deliveryIncome,
        refunds: t.salesReturns,
        netSales: t.netSales,
        vat: t.vat,
        cogs: t.cogs,
        grossProfit: t.grossProfit,
        expenses: expenseBreakdown.map((e) => ({ name: e.category, amount: e.amount })),
        totalExpenses: t.expenses,
        netProfit: t.netProfit,
        grossMarginPct: t.grossMargin.toFixed(1),
        netMarginPct: t.netMargin.toFixed(1),
        averageOrder: t.averageOrder,
        warnings,
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/sales-by-product?period&startDate&endDate&basis=delivered|placed&search
 *   basis=delivered (default) — delivered orders, on the delivery day (matches Profit & Loss)
 *   basis=placed              — every live order (not cancelled / returned), on the order day
 * Revenue per line = line total minus its share of the Order Discount; cost = cost price saved on the order.
 */
export async function getSalesByProductReport(req, res, next) {
  try {
    const { period = 'all', startDate, endDate, search = '' } = req.query
    const basis = req.query.basis === 'placed' ? 'placed' : 'delivered'
    const { from, to, label } = bdPeriod(period, startDate, endDate)
    const range = dateRange(from, to)

    const filter =
      basis === 'placed'
        ? { status: { $nin: NON_SALE_STATUSES }, ...(range ? { createdAt: range } : {}) }
        : { status: 'Delivered', deliveredAt: range || { $ne: null } }

    const orders = await CustomerOrder.find(filter)
      .select('pricing items.product items.productId items.variantId items.name items.genericName items.category items.brand items.image items.packSize items.quantity items.unitCost items.lineTotal')
      .lean()

    // cost price for lines saved before the cost snapshot existed
    const missing = [...new Set(orders.flatMap((o) => o.items.filter((i) => i.unitCost == null).map((i) => String(i.product))))]
    const costMap = new Map()
    if (missing.length) {
      for (const p of await Product.find({ _id: { $in: missing } }).select('purchasePrice variants.variantId variants.purchasePrice').lean()) {
        costMap.set(String(p._id), Number(p.purchasePrice) || 0)
        for (const v of p.variants || []) costMap.set(`${p._id}:${v.variantId}`, Number(v.purchasePrice) > 0 ? Number(v.purchasePrice) : Number(p.purchasePrice) || 0)
      }
    }

    const agg = new Map()
    for (const o of orders) {
      const subtotal = Number(o.pricing?.subtotal) || 0
      const discountShare = subtotal > 0 ? (Number(o.pricing?.orderDiscount) || 0) / subtotal : 0
      for (const i of o.items || []) {
        const qty = Number(i.quantity) || 0
        const gross = Number(i.lineTotal) || 0
        const discount = gross * discountShare
        const unitCost = i.unitCost ?? costMap.get(i.variantId ? `${i.product}:${i.variantId}` : String(i.product)) ?? 0
        const key = i.productId || String(i.product)
        const row = agg.get(key) || {
          productId: i.productId || '',
          name: i.name || 'Unnamed product',
          genericName: i.genericName || '—',
          category: i.category || 'General',
          brand: i.brand || '',
          image: i.image || '',
          orders: 0,
          unitsSold: 0,
          grossSales: 0,
          discount: 0,
          revenue: 0,
          cost: 0,
          profit: 0,
        }
        row.orders += 1
        row.unitsSold += qty
        row.grossSales += gross
        row.discount += discount
        row.revenue += gross - discount
        row.cost += unitCost * qty
        agg.set(key, row)
      }
    }

    let rows = [...agg.values()].map((r) => {
      const out = { ...r, grossSales: r2(r.grossSales), discount: r2(r.discount), revenue: r2(r.revenue), cost: r2(r.cost) }
      out.profit = r2(out.revenue - out.cost)
      out.marginPct = out.revenue > 0 ? Math.round((out.profit / out.revenue) * 1000) / 10 : 0
      return out
    })
    rows.sort((a, b) => b.revenue - a.revenue)

    const q = String(search).trim().toLowerCase()
    if (q) rows = rows.filter((r) => [r.name, r.genericName, r.productId, r.category, r.brand].some((v) => String(v).toLowerCase().includes(q)))

    const totals = rows.reduce(
      (t, r) => ({
        unitsSold: t.unitsSold + r.unitsSold,
        grossSales: r2(t.grossSales + r.grossSales),
        discount: r2(t.discount + r.discount),
        revenue: r2(t.revenue + r.revenue),
        cost: r2(t.cost + r.cost),
        profit: r2(t.profit + r.profit),
      }),
      { unitsSold: 0, grossSales: 0, discount: 0, revenue: 0, cost: 0, profit: 0 },
    )

    res.json({ success: true, period, basis, label, orders: orders.length, count: rows.length, totals, data: rows })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/order-report  (and GET /api/admin/orders)
 * Paginated orders with status breakdown, date range, search & summary.
 */
export async function getOrderReport(req, res, next) {
  try {
    const {
      page = 1,
      limit = 24,
      status = '',
      view = '',
      search = '',
      from = '',
      to = '',
      branchId = '',
    } = req.query

    const viewStatusMap = {
      returned: 'Returned',
      cancelled: 'Cancelled',
      'cancel-request': 'Cancel Request',
      pending: 'Pending',
      accepted: 'Accepted',
      delivered: 'Delivered',
    }
    const effectiveStatus = status || viewStatusMap[String(view || '').toLowerCase()] || ''

    const baseFilter = {}
    if (branchId && branchId !== 'all') baseFilter.branchId = branchId
    if (from || to) {
      baseFilter.createdAt = {}
      if (from) baseFilter.createdAt.$gte = new Date(from)
      if (to) {
        const end = new Date(to)
        end.setHours(23, 59, 59, 999)
        baseFilter.createdAt.$lte = end
      }
    }
    if (search.trim()) {
      const rx = new RegExp(search.trim(), 'i')
      baseFilter.$or = [
        { invoiceNo: rx },
        { customerName: rx },
        { customerPhone: rx },
        { 'items.name': rx },
      ]
    }

    const [allMatching, catalogProducts] = await Promise.all([
      SaleOrder.find(baseFilter).sort({ createdAt: -1 }).lean(),
      Product.find({}, { productId: 1, brand: 1 }).lean(),
    ])

    const brandByProdId = new Map()
    const brandByCode = new Map()
    for (const p of catalogProducts) {
      brandByProdId.set(String(p._id), p.brand || 'UMBC Pharma')
      if (p.productId) brandByCode.set(p.productId.toUpperCase(), p.brand || 'UMBC Pharma')
    }

    const byStatus = { All: allMatching.length }
    let salesAmount = 0
    for (const o of allMatching) {
      byStatus[o.status] = (byStatus[o.status] || 0) + 1
      if (o.status !== 'Cancelled' && o.status !== 'Returned') {
        salesAmount += Number(o.totalAmount) || 0
      }
    }

    const statusFiltered = effectiveStatus
      ? allMatching.filter((o) => o.status === effectiveStatus)
      : allMatching

    const pageNum = Math.max(1, Number(page) || 1)
    const limitNum = Math.max(1, Math.min(100, Number(limit) || 24))
    const total = statusFiltered.length
    const pages = Math.max(1, Math.ceil(total / limitNum))
    const sliced = statusFiltered.slice((pageNum - 1) * limitNum, pageNum * limitNum)

    const data = sliced.map((o) => {
      const items = Array.isArray(o.items) ? o.items : []
      const brands = Array.from(
        new Set(
          items
            .map(
              (it) =>
                brandByProdId.get(String(it.productId)) ||
                brandByCode.get(String(it.productCode || '').toUpperCase()),
            )
            .filter(Boolean),
        ),
      )
      const totalUnits = items.reduce((s, it) => s + (Number(it.qty) || 0), 0)
      return {
        _id: o._id,
        orderId: o.invoiceNo,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt || o.createdAt,
        customerName: o.customerName || 'Walk-in Customer',
        customerPhone: o.customerPhone || '',
        items,
        brands,
        totalUnits,
        total: Number(o.totalAmount) || 0,
        paymentStatus: Number(o.dueAmount) > 0 ? 'Due' : 'Paid',
        status: o.status,
        cancelReason: o.cancelReason || '',
      }
    })

    res.json({
      success: true,
      data,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages,
        hasNextPage: pageNum < pages,
      },
      summary: {
        salesAmount,
        byStatus,
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/top-selling
 * Ranked leaderboard of best-performing medicines by revenue & units sold.
 */
export async function getTopSellingReport(req, res, next) {
  try {
    const { period = 'all', startDate, endDate, branchId, limit = 20 } = req.query
    const { start, end, label } = resolveDateRange(period, startDate, endDate)

    const orderFilter = { status: { $nin: ['Cancelled', 'Returned'] } }
    if (branchId && branchId !== 'all') orderFilter.branchId = branchId
    if (start && end) orderFilter.createdAt = { $gte: start, $lte: end }

    const [orders, catalogProducts] = await Promise.all([
      SaleOrder.find(orderFilter).lean(),
      Product.find({}, { productId: 1, name: 1, genericName: 1, brand: 1, image: 1 }).lean(),
    ])

    const byId = new Map()
    const byCode = new Map()
    for (const p of catalogProducts) {
      byId.set(String(p._id), p)
      if (p.productId) byCode.set(p.productId.toUpperCase(), p)
    }

    const aggMap = new Map()
    for (const order of orders) {
      for (const item of order.items || []) {
        const meta =
          byId.get(String(item.productId)) ||
          byCode.get(String(item.productCode || '').toUpperCase())
        const code = meta?.productId || item.productCode || String(item.productId || item.name)
        const qty = Number(item.qty) || 0
        const revenue = Number(item.lineTotal) || Number(item.sellingPrice || 0) * qty

        const existing = aggMap.get(code) || {
          productId: code,
          name: meta?.name || item.name || 'Unnamed Medicine',
          genericName: meta?.genericName || item.genericName || '-',
          brand: meta?.brand || 'UMBC Pharma',
          image: meta?.image || '/images/med-tablets.jpg',
          unitsSold: 0,
          revenue: 0,
        }
        existing.unitsSold += qty
        existing.revenue += revenue
        aggMap.set(code, existing)
      }
    }

    const sorted = Array.from(aggMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, Math.max(1, Number(limit) || 20))

    const totalRevenue = sorted.reduce((s, m) => s + m.revenue, 0)
    const ranked = sorted.map((m, idx) => ({
      ...m,
      rank: idx + 1,
      sharePct: totalRevenue > 0 ? Number(((m.revenue / totalRevenue) * 100).toFixed(1)) : 0,
    }))

    const topByVolume = [...ranked].sort((a, b) => b.unitsSold - a.unitsSold)[0] || null

    res.json({
      success: true,
      period,
      label,
      totalRevenue,
      topByRevenue: ranked[0] || null,
      topByVolume,
      data: ranked,
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/returns
 * Returned, Cancelled & Cancel Request orders summary.
 */
export async function getReturnsReport(req, res, next) {
  try {
    const { from = '', to = '', branchId = '' } = req.query
    const filter = { status: { $in: ['Returned', 'Cancelled', 'Cancel Request'] } }
    if (branchId && branchId !== 'all') filter.branchId = branchId
    if (from || to) {
      filter.updatedAt = {}
      if (from) filter.updatedAt.$gte = new Date(from)
      if (to) {
        const end = new Date(to)
        end.setHours(23, 59, 59, 999)
        filter.updatedAt.$lte = end
      }
    }

    const orders = await SaleOrder.find(filter).sort({ updatedAt: -1 }).lean()
    const data = orders.map((o) => ({
      _id: o._id,
      orderId: o.invoiceNo,
      updatedAt: o.updatedAt || o.createdAt,
      customerName: o.customerName || 'Walk-in Customer',
      items: Array.isArray(o.items) ? o.items : [],
      total: Number(o.totalAmount) || 0,
      paymentStatus: Number(o.dueAmount) > 0 ? 'Due' : 'Paid',
      status: o.status,
      cancelReason: o.cancelReason || '',
    }))

    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/stock
 * Category-wise inventory valuation & low-stock alerts from Product & BranchStock.
 */
export async function getStockReport(req, res, next) {
  try {
    const { branchId = '' } = req.query
    const stockFilter = branchId && branchId !== 'all' ? { branchId } : {}

    const [products, branchStocks] = await Promise.all([
      Product.find().lean(),
      BranchStock.find(stockFilter).lean(),
    ])

    const stockQtyByProduct = new Map()
    const alertByProduct = new Map()
    for (const bs of branchStocks) {
      const pid = String(bs.productId)
      stockQtyByProduct.set(pid, (stockQtyByProduct.get(pid) || 0) + (Number(bs.qty) || 0))
      if (!alertByProduct.has(pid)) alertByProduct.set(pid, Number(bs.minAlert) || 20)
    }

    const catMap = new Map()
    for (const p of products) {
      const cat = p.category || 'Uncategorized'
      const pid = String(p._id)
      const units = branchStocks.length > 0 && stockQtyByProduct.has(pid)
        ? stockQtyByProduct.get(pid)
        : Number(p.quantity) || 0
      const minAlert = alertByProduct.get(pid) || 20
      const costPrice = Number(p.purchasePrice) || 0
      const sellPrice = Number(p.newPrice ?? p.sellingPrice) || 0

      const cur = catMap.get(cat) || {
        category: cat,
        skus: 0,
        units: 0,
        costValue: 0,
        retailValue: 0,
        lowCount: 0,
      }
      cur.skus += 1
      cur.units += units
      cur.costValue += units * costPrice
      cur.retailValue += units * sellPrice
      if (units <= minAlert) cur.lowCount += 1
      catMap.set(cat, cur)
    }

    const data = Array.from(catMap.values()).sort((a, b) => b.retailValue - a.retailValue)
    res.json({ success: true, count: data.length, data })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/purchase-report  (and GET /api/purchases)
 * Paginated supplier purchases with totals & due calculation.
 */
export async function getPurchaseReport(req, res, next) {
  try {
    const {
      page = 1,
      limit = 24,
      supplier = '',
      from = '',
      to = '',
      branchId = '',
    } = req.query

    const filter = {}
    if (supplier) filter.supplierId = supplier
    if (branchId && branchId !== 'all') filter.branchId = branchId
    if (from || to) {
      filter.purchaseDate = {}
      if (from) filter.purchaseDate.$gte = new Date(from)
      if (to) {
        const end = new Date(to)
        end.setHours(23, 59, 59, 999)
        filter.purchaseDate.$lte = end
      }
    }

    const allDocs = await Purchase.find(filter).sort({ purchaseDate: -1 }).lean()

    const summary = allDocs.reduce(
      (acc, p) => {
        acc.totalInvoices += 1
        acc.totalAmount += Number(p.totalAmount) || 0
        acc.paidAtPurchase += Number(p.paidAmount) || 0
        acc.dueAtPurchase += Number(p.dueAmount) || 0
        return acc
      },
      { totalInvoices: 0, totalAmount: 0, paidAtPurchase: 0, dueAtPurchase: 0 },
    )

    const pageNum = Math.max(1, Number(page) || 1)
    const limitNum = Math.max(1, Math.min(100, Number(limit) || 24))
    const totalItems = allDocs.length
    const totalPages = Math.max(1, Math.ceil(totalItems / limitNum))
    const sliced = allDocs.slice((pageNum - 1) * limitNum, pageNum * limitNum)

    const data = sliced.map((p) => {
      const items = Array.isArray(p.items) ? p.items : []
      return {
        ...p,
        itemCount: items.length,
        totalUnits: p.totalUnits || items.reduce((s, i) => s + (Number(i.quantity) || 0), 0),
      }
    })

    res.json({
      success: true,
      data,
      pagination: {
        page: pageNum,
        limit: limitNum,
        totalItems,
        totalPages,
        hasNextPage: pageNum < totalPages,
      },
      summary,
    })
  } catch (error) {
    next(error)
  }
}

/**
 * POST /api/purchases
 */
export async function createPurchase(req, res, next) {
  try {
    const {
      supplierId = '',
      supplierName,
      items = [],
      paidAmount = 0,
      purchaseDate,
      branchId = null,
      note = '',
    } = req.body

    if (!supplierName || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'supplierName and at least one purchase item are required',
      })
    }

    const normalizedItems = items.map((i) => {
      const qty = Number(i.quantity) || 0
      const cost = Number(i.unitCost) || 0
      return {
        ...i,
        quantity: qty,
        unitCost: cost,
        lineTotal: Number((qty * cost).toFixed(2)),
      }
    })

    const totalUnits = normalizedItems.reduce((s, i) => s + i.quantity, 0)
    const totalAmount = normalizedItems.reduce((s, i) => s + i.lineTotal, 0)
    const paid = Math.min(totalAmount, Math.max(0, Number(paidAmount) || 0))
    const dueAmount = Math.max(0, Number((totalAmount - paid).toFixed(2)))
    const paymentStatus = dueAmount === 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Due'

    const count = await Purchase.countDocuments()
    const invoiceNo = req.body.invoiceNo || `PUR-${10001 + count}`

    const doc = await Purchase.create({
      invoiceNo,
      purchaseDate: purchaseDate ? new Date(purchaseDate) : new Date(),
      supplierId,
      supplierName,
      branchId,
      items: normalizedItems,
      totalUnits,
      totalAmount,
      paidAmount: paid,
      dueAmount,
      paymentStatus,
      note,
    })

    res.status(201).json({ success: true, data: doc })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/expense-report
 * Live operating expenses with category & date filtering and dynamic largest-category share.
 */
export async function getExpenseReport(req, res, next) {
  try {
    const { category = 'all', from = '', to = '', branchId = '' } = req.query
    const baseFilter = {}
    if (branchId && branchId !== 'all') baseFilter.branchId = branchId
    if (from || to) {
      baseFilter.date = {}
      if (from) baseFilter.date.$gte = new Date(from)
      if (to) {
        const end = new Date(to)
        end.setHours(23, 59, 59, 999)
        baseFilter.date.$lte = end
      }
    }

    const allExpenses = await Expense.find(baseFilter).sort({ date: -1 }).lean()
    const categories = Array.from(new Set(allExpenses.map((e) => e.category).filter(Boolean)))

    const filtered =
      category && category !== 'all'
        ? allExpenses.filter((e) => e.category === category)
        : allExpenses

    const totalExpense = filtered.reduce((s, e) => s + (Number(e.amount) || 0), 0)

    const catTotals = new Map()
    for (const e of filtered) {
      const cat = e.category || 'Uncategorized'
      catTotals.set(cat, (catTotals.get(cat) || 0) + (Number(e.amount) || 0))
    }

    let largestExpense = { category: '—', amount: 0, pct: '0.0' }
    for (const [cat, amt] of catTotals.entries()) {
      if (amt > largestExpense.amount) {
        largestExpense = {
          category: cat,
          amount: amt,
          pct: totalExpense > 0 ? ((amt / totalExpense) * 100).toFixed(1) : '0.0',
        }
      }
    }

    const data = filtered.map((e) => ({
      _id: e._id,
      date: e.date ? new Date(e.date).toISOString().slice(0, 10) : '',
      title: e.title,
      category: e.category,
      account: e.accountName || (typeof e.account === 'string' ? e.account : '') || 'Cash Counter',
      amount: Number(e.amount) || 0,
      scope: e.scope,
    }))

    res.json({
      success: true,
      count: data.length,
      totalAllCount: allExpenses.length,
      totalExpense,
      categories,
      largestExpense,
      data,
    })
  } catch (error) {
    next(error)
  }
}
