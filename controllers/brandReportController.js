import CustomerOrder from '../models/CustomerOrder.js'
import { Brand } from '../models/Catalog.js'
import { NON_SALE_STATUSES } from '../config/orderOptions.js'
import { escapeRegex } from '../utils/pagination.js'
import { dateRange } from './adminOrderController.js'

/**
 * GET /api/admin/orders/reports/brand-wise?from=YYYY-MM-DD&to=YYYY-MM-DD&search=&sort=sales|units|orders|growth|name
 *
 * Brand performance in app orders:
 *  - per brand: orders, customers, units, sales, delivered / in-progress / lost value,
 *    share, average unit price, growth vs the previous period of the same length,
 *    brand logo + id from the catalog, and every product of the brand
 *  - summary + daily (or monthly) trend for the charts
 * Sales = item value (before delivery charge / VAT). Cancelled & returned items are "lost", not sales.
 */

const TZ = '+06:00'
const DAY = 24 * 60 * 60 * 1000
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '')
const ymd = (d) => new Date(d.getTime() + 6 * 60 * 60 * 1000).toISOString().slice(0, 10) // BD date

const LOST = { $in: ['$status', NON_SALE_STATUSES] }
const DELIVERED = { $eq: ['$status', 'Delivered'] }
const when = (cond, yes, no = 0) => ({ $cond: [cond, yes, no] })

/** Stages shared by every aggregation: unwind items, name the brand, optional search. */
function itemStages(match, search) {
  return [
    { $match: match },
    { $unwind: '$items' },
    {
      $addFields: {
        brandName: {
          $let: {
            vars: { b: { $trim: { input: { $ifNull: ['$items.brand', ''] } } } },
            in: { $cond: [{ $eq: ['$$b', ''] }, 'Unbranded', '$$b'] },
          },
        },
      },
    },
    ...(search ? [{ $match: { brandName: new RegExp(escapeRegex(search), 'i') } }] : []),
  ]
}

/** Previous period with the same length (only when both dates are given). */
function previousRange(from, to) {
  if (!isDate(from) || !isDate(to)) return null
  const start = new Date(`${from}T00:00:00.000${TZ}`)
  const end = new Date(`${to}T23:59:59.999${TZ}`)
  const days = Math.round((end - start + 1) / DAY)
  const prevEnd = new Date(start.getTime() - 1)
  const prevStart = new Date(start.getTime() - days * DAY)
  return { range: { $gte: prevStart, $lte: prevEnd }, from: ymd(prevStart), to: ymd(prevEnd), days }
}

const growth = (now, before) => (before > 0 ? round2(((now - before) / before) * 100) : now > 0 ? null : 0)

/** Daily points; filled with zero days when the range is known, monthly when it is long. */
function buildTrend(points, from, to) {
  const map = new Map(points.map((p) => [p._id, p]))
  let days = []
  if (isDate(from) && isDate(to)) {
    for (let t = new Date(`${from}T00:00:00Z`); t <= new Date(`${to}T00:00:00Z`); t = new Date(t.getTime() + DAY)) {
      days.push(t.toISOString().slice(0, 10))
    }
  } else if (points.length) {
    const sorted = points.map((p) => p._id).sort()
    for (let t = new Date(`${sorted[0]}T00:00:00Z`); t <= new Date(`${sorted[sorted.length - 1]}T00:00:00Z`); t = new Date(t.getTime() + DAY)) {
      days.push(t.toISOString().slice(0, 10))
    }
  }
  let rows = days.map((d) => ({ date: d, sales: round2(map.get(d)?.sales), units: map.get(d)?.units || 0, orders: map.get(d)?.orders || 0 }))

  let bucket = 'day'
  if (rows.length > 62) {
    bucket = 'month'
    const months = new Map()
    rows.forEach((r) => {
      const key = r.date.slice(0, 7)
      const m = months.get(key) || { date: key, sales: 0, units: 0, orders: 0 }
      m.sales = round2(m.sales + r.sales)
      m.units += r.units
      m.orders += r.orders
      months.set(key, m)
    })
    rows = [...months.values()]
  }
  return { bucket, points: rows }
}

export async function getBrandWiseReport(req, res, next) {
  try {
    const { from, to } = req.query
    const search = String(req.query.search || '').trim().slice(0, 100)
    const match = {}
    const range = dateRange(from, to)
    if (range) match.createdAt = range
    const prev = previousRange(from, to)

    const [brandRows, trendRaw, prevRows] = await Promise.all([
      CustomerOrder.aggregate([
        ...itemStages(match, search),
        {
          $group: {
            _id: { brand: '$brandName', product: '$items.productId' },
            name: { $first: '$items.name' },
            genericName: { $first: '$items.genericName' },
            image: { $first: '$items.image' },
            orderIds: { $addToSet: '$_id' },
            customerIds: { $addToSet: '$customer' },
            units: { $sum: when(LOST, 0, '$items.quantity') },
            sales: { $sum: when(LOST, 0, '$items.lineTotal') },
            delivered: { $sum: when(DELIVERED, '$items.lineTotal') },
            lostUnits: { $sum: when(LOST, '$items.quantity') },
            lostValue: { $sum: when(LOST, '$items.lineTotal') },
            lastOrderAt: { $max: '$createdAt' },
          },
        },
        { $sort: { sales: -1, units: -1 } },
        {
          $group: {
            _id: '$_id.brand',
            orderSets: { $push: '$orderIds' },
            customerSets: { $push: '$customerIds' },
            units: { $sum: '$units' },
            sales: { $sum: '$sales' },
            delivered: { $sum: '$delivered' },
            lostUnits: { $sum: '$lostUnits' },
            lostValue: { $sum: '$lostValue' },
            lastOrderAt: { $max: '$lastOrderAt' },
            products: {
              $push: {
                productId: '$_id.product',
                name: '$name',
                genericName: '$genericName',
                image: '$image',
                orders: { $size: '$orderIds' },
                units: '$units',
                sales: '$sales',
                lostUnits: '$lostUnits',
              },
            },
          },
        },
        {
          $project: {
            units: 1,
            sales: 1,
            delivered: 1,
            lostUnits: 1,
            lostValue: 1,
            lastOrderAt: 1,
            products: 1,
            orders: { $size: { $reduce: { input: '$orderSets', initialValue: [], in: { $setUnion: ['$$value', '$$this'] } } } },
            customers: { $size: { $reduce: { input: '$customerSets', initialValue: [], in: { $setUnion: ['$$value', '$$this'] } } } },
          },
        },
      ]),
      CustomerOrder.aggregate([
        ...itemStages(match, search),
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ } },
            sales: { $sum: when(LOST, 0, '$items.lineTotal') },
            units: { $sum: when(LOST, 0, '$items.quantity') },
            orderIds: { $addToSet: '$_id' },
          },
        },
        { $project: { sales: 1, units: 1, orders: { $size: '$orderIds' } } },
      ]),
      prev
        ? CustomerOrder.aggregate([
            ...itemStages({ createdAt: prev.range }, search),
            { $group: { _id: '$brandName', sales: { $sum: when(LOST, 0, '$items.lineTotal') }, units: { $sum: when(LOST, 0, '$items.quantity') } } },
          ])
        : [],
    ])

    // Catalog info (logo, BRD-id) — matched by name, case-insensitive
    const catalog = await Brand.find({
      name: { $in: brandRows.map((r) => new RegExp(`^${escapeRegex(r._id)}$`, 'i')) },
    })
      .select('brandId name image country status')
      .lean()
    const byName = new Map(catalog.map((b) => [b.name.toLowerCase(), b]))
    const prevByName = new Map(prevRows.map((p) => [p._id, p]))

    const totalSales = brandRows.reduce((s, r) => s + r.sales, 0)
    let rows = brandRows.map((r) => {
      const info = byName.get(String(r._id).toLowerCase())
      const before = prevByName.get(r._id)
      const inProgress = round2(r.sales - r.delivered)
      return {
        brand: r._id,
        brandId: info?.brandId || '',
        image: info?.image || '',
        country: info?.country || '',
        inCatalog: Boolean(info),
        orders: r.orders,
        customers: r.customers,
        units: r.units,
        sales: round2(r.sales),
        deliveredSales: round2(r.delivered),
        inProgressSales: inProgress,
        lostUnits: r.lostUnits,
        lostValue: round2(r.lostValue),
        avgUnitPrice: r.units > 0 ? round2(r.sales / r.units) : 0,
        share: totalSales > 0 ? round2((r.sales / totalSales) * 100) : 0,
        previousSales: prev ? round2(before?.sales) : null,
        growth: prev ? growth(r.sales, before?.sales || 0) : null,
        productCount: r.products.length,
        products: r.products.map((p) => ({
          ...p,
          sales: round2(p.sales),
          avgUnitPrice: p.units > 0 ? round2(p.sales / p.units) : 0,
          share: r.sales > 0 ? round2((p.sales / r.sales) * 100) : 0,
        })),
        lastOrderAt: r.lastOrderAt,
      }
    })

    const SORTS = {
      units: (a, b) => b.units - a.units,
      orders: (a, b) => b.orders - a.orders,
      growth: (a, b) => (b.growth ?? Infinity) - (a.growth ?? Infinity),
      name: (a, b) => a.brand.localeCompare(b.brand),
    }
    rows.sort(SORTS[req.query.sort] || ((a, b) => b.sales - a.sales || b.units - a.units))
    rows = rows.map((r, i) => ({ rank: i + 1, ...r }))

    const sum = (key) => round2(rows.reduce((s, r) => s + r[key], 0))
    const orderCount = await CustomerOrder.aggregate([
      ...itemStages(match, search),
      { $group: { _id: '$_id' } },
      { $count: 'n' },
    ])
    const prevTotal = prev ? prevRows.reduce((s, p) => s + p.sales, 0) : null
    const top = [...rows].sort((a, b) => b.sales - a.sales)[0] || null

    res.json({
      success: true,
      data: rows,
      summary: {
        brands: rows.length,
        orders: orderCount[0]?.n || 0,
        totalUnits: rows.reduce((s, r) => s + r.units, 0),
        totalSales: sum('sales'),
        deliveredSales: sum('deliveredSales'),
        inProgressSales: sum('inProgressSales'),
        lostValue: sum('lostValue'),
        lostUnits: rows.reduce((s, r) => s + r.lostUnits, 0),
        avgSalesPerBrand: rows.length ? round2(totalSales / rows.length) : 0,
        topBrand: top && top.sales > 0 ? { brand: top.brand, sales: top.sales, share: top.share } : null,
        previous: prev ? { from: prev.from, to: prev.to, totalSales: round2(prevTotal), growth: growth(totalSales, prevTotal) } : null,
      },
      trend: buildTrend(trendRaw, from, to),
    })
  } catch (error) {
    next(error)
  }
}
