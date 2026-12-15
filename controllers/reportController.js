import SaleOrder from '../models/SaleOrder.js'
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

/**
 * GET /api/reports/profit-loss
 */
export async function getProfitLossReport(req, res, next) {
  try {
    const { period = 'month', startDate, endDate, branchId } = req.query
    const { start, end, label } = resolveDateRange(period, startDate, endDate)

    const orderFilter = {}
    const expenseFilter = {}

    if (branchId && branchId !== 'all') {
      orderFilter.branchId = branchId
      expenseFilter.branchId = branchId
    }
    if (start && end) {
      orderFilter.createdAt = { $gte: start, $lte: end }
      expenseFilter.date = { $gte: start, $lte: end }
    }

    const [orders, expenseDocs] = await Promise.all([
      SaleOrder.find(orderFilter).lean(),
      Expense.find(expenseFilter).lean(),
    ])

    const validOrders = orders.filter((o) => o.status !== 'Cancelled' && o.status !== 'Returned')
    const returnedOrders = orders.filter((o) => o.status === 'Returned')

    let pieces = 0
    let productSales = 0
    let discounts = 0
    let cogs = 0

    for (const order of validOrders) {
      discounts += Number(order.discount) || 0
      const items = Array.isArray(order.items) ? order.items : []
      for (const item of items) {
        const qty = Number(item.qty) || 0
        pieces += qty
        productSales += Number(item.lineTotal) || Number(item.sellingPrice || 0) * qty
        cogs += (Number(item.purchasePrice) || 0) * qty
      }
      if (items.length === 0) {
        productSales += Number(order.subtotal ?? order.totalAmount) || 0
      }
    }

    const refunds = returnedOrders.reduce((s, o) => s + (Number(o.totalAmount) || 0), 0)
    const netSales = productSales - discounts - refunds
    const grossProfit = netSales - cogs

    // Group expenses by category/title
    const expMap = new Map()
    for (const exp of expenseDocs) {
      const key = exp.category || exp.title || 'General Expense'
      expMap.set(key, (expMap.get(key) || 0) + (Number(exp.amount) || 0))
    }
    const expenses = Array.from(expMap.entries())
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount)

    const totalExpenses = expenses.reduce((s, e) => s + e.amount, 0)
    const netProfit = grossProfit - totalExpenses
    const grossMarginPct = netSales > 0 ? ((grossProfit / netSales) * 100).toFixed(1) : '0.0'
    const netMarginPct = netSales > 0 ? ((netProfit / netSales) * 100).toFixed(1) : '0.0'

    res.json({
      success: true,
      data: {
        period,
        label,
        orders: validOrders.length,
        pieces,
        productSales,
        discounts,
        refunds,
        netSales,
        cogs,
        grossProfit,
        expenses,
        totalExpenses,
        netProfit,
        grossMarginPct,
        netMarginPct,
      },
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/reports/sales-by-product
 */
export async function getSalesByProductReport(req, res, next) {
  try {
    const { period = 'all', startDate, endDate, branchId, search = '' } = req.query
    const { start, end, label } = resolveDateRange(period, startDate, endDate)

    const orderFilter = { status: { $nin: ['Cancelled', 'Returned'] } }
    if (branchId && branchId !== 'all') {
      orderFilter.branchId = branchId
    }
    if (start && end) {
      orderFilter.createdAt = { $gte: start, $lte: end }
    }

    const [orders, catalogProducts] = await Promise.all([
      SaleOrder.find(orderFilter).lean(),
      Product.find({}, { productId: 1, name: 1, genericName: 1, category: 1, image: 1 }).lean(),
    ])

    const productMetaById = new Map()
    const productMetaByCode = new Map()
    for (const p of catalogProducts) {
      productMetaById.set(String(p._id), p)
      if (p.productId) productMetaByCode.set(p.productId.toUpperCase(), p)
    }

    const aggMap = new Map()
    for (const order of orders) {
      for (const item of order.items || []) {
        const meta =
          productMetaById.get(String(item.productId)) ||
          productMetaByCode.get(String(item.productCode || '').toUpperCase())

        const code = meta?.productId || item.productCode || String(item.productId || item.name)
        const qty = Number(item.qty) || 0
        const revenue = Number(item.lineTotal) || Number(item.sellingPrice || 0) * qty
        const cost = (Number(item.purchasePrice) || 0) * qty

        const existing = aggMap.get(code) || {
          productId: code,
          name: meta?.name || item.name || 'Unnamed Medicine',
          genericName: meta?.genericName || item.genericName || '-',
          category: meta?.category || 'General',
          image: meta?.image || '/images/med-tablets.jpg',
          unitsSold: 0,
          revenue: 0,
          cost: 0,
          profit: 0,
        }

        existing.unitsSold += qty
        existing.revenue += revenue
        existing.cost += cost
        existing.profit = existing.revenue - existing.cost
        aggMap.set(code, existing)
      }
    }

    let rows = Array.from(aggMap.values()).sort((a, b) => b.revenue - a.revenue)

    const q = search.trim().toLowerCase()
    if (q) {
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.genericName.toLowerCase().includes(q) ||
          r.productId.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q),
      )
    }

    const totals = rows.reduce(
      (acc, r) => {
        acc.unitsSold += r.unitsSold
        acc.revenue += r.revenue
        acc.cost += r.cost
        acc.profit += r.profit
        return acc
      },
      { unitsSold: 0, revenue: 0, cost: 0, profit: 0 },
    )

    res.json({
      success: true,
      period,
      label,
      count: rows.length,
      totals,
      data: rows,
    })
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
