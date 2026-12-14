import Product from '../models/Product.js'
import { HealthConcern } from '../models/Catalog.js'
import { getPagination, buildPaginationMeta, escapeRegex } from '../utils/pagination.js'

/**
 * Top Health Concerns for the app / website.
 *
 *   GET /api/health-concerns         list: type name + image + product count (paginated)
 *   GET /api/health-concerns/:id     one concern (HC-1001 or Mongo _id)
 *
 * Products of a concern: GET /api/products/health-concern/:id
 */

const SORTS = {
  name: (a, b) => a.typeName.localeCompare(b.typeName),
  productCount: (a, b) => b.productCount - a.productCount || a.typeName.localeCompare(b.typeName),
  newest: (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
  oldest: (a, b) => new Date(a.createdAt) - new Date(b.createdAt),
}

/**
 * Product count per concern, ONE aggregate for the whole list.
 * Only Active products are counted (what a customer can actually see / buy).
 */
async function countProducts(ids) {
  if (ids.length === 0) return new Map()
  const rows = await Product.aggregate([
    { $match: { status: 'Active', healthConcerns: { $in: ids } } },
    { $unwind: '$healthConcerns' },
    { $match: { healthConcerns: { $in: ids } } },
    { $group: { _id: '$healthConcerns', count: { $sum: 1 } } },
  ])
  return new Map(rows.map((r) => [r._id, r.count]))
}

const toItem = (doc, counts) => ({
  _id: doc._id,
  healthConcernId: doc.healthConcernId,
  typeName: doc.name,
  name: doc.name,
  slug: doc.slug || '',
  image: doc.image || '',
  productCount: counts.get(doc.healthConcernId) || 0,
  status: doc.status,
  productsApi: `/api/products/health-concern/${doc.healthConcernId}`,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
})

/**
 * GET /api/health-concerns
 * Query (all optional):
 *   page=1, limit=12            pagination (max 100)
 *   search=pain                 by type name or id
 *   sort=name|productCount|newest|oldest   (default: name)
 *   hasProducts=true            only concerns that have at least one product
 *   status=Active|Inactive|all  (default: Active)
 */
export async function getHealthConcernList(req, res, next) {
  try {
    const { page, limit, skip } = getPagination(req.query)
    const sortKey = SORTS[req.query.sort] ? req.query.sort : 'name'

    const filter = {}
    const status = String(req.query.status ?? 'Active').trim()
    if (status.toLowerCase() !== 'all') filter.status = status
    const search = String(req.query.search ?? '').trim()
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i')
      filter.$or = [{ name: rx }, { healthConcernId: rx }]
    }

    const docs = await HealthConcern.find(filter).lean()
    const counts = await countProducts(docs.map((d) => d.healthConcernId))
    let items = docs.map((d) => toItem(d, counts))
    if (String(req.query.hasProducts) === 'true') items = items.filter((i) => i.productCount > 0)
    items.sort(SORTS[sortKey])

    const totalItems = items.length
    res.json({
      success: true,
      count: Math.max(0, Math.min(limit, totalItems - skip)),
      data: items.slice(skip, skip + limit),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      sort: sortKey,
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/health-concerns/:id   (HC-1001 or Mongo _id)
 */
export async function getHealthConcernDetails(req, res, next) {
  try {
    const doc = await HealthConcern.findOne(HealthConcern.idLookup(req.params.id)).lean()
    if (!doc) return res.status(404).json({ success: false, message: 'Health concern not found' })
    const counts = await countProducts([doc.healthConcernId])
    res.json({ success: true, data: toItem(doc, counts) })
  } catch (error) {
    next(error)
  }
}
