import Product from '../models/Product.js'
import SearchEvent from '../models/SearchEvent.js'
import { Brand } from '../models/Catalog.js'
import { withHealthConcern } from './productController.js'
import { getPagination, buildPaginationMeta, escapeRegex } from '../utils/pagination.js'

/**
 * Product search for the app / website.
 *   GET /api/search?q=           full results, ranked — the search is recorded for Popular Searches
 *   GET /api/search/suggestions  live suggestions while typing (not recorded)
 *   GET /api/search/popular      most searched terms
 *   GET /api/search/top-companies brands with products ("Top Companies")
 * Searched fields: product name (title), generic name, brand (company) — and sub title.
 */

const MAX_TERM = 60
const ACTIVE = { status: 'Active' }
// cost price is internal — never sent to the app
const HIDDEN_FIELDS = { purchasePrice: 0, 'variants.purchasePrice': 0, __v: 0 }

/** Clean the search text: trim, single spaces, max 60 chars. */
const cleanTerm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TERM)
const keyOf = (term) => term.toLowerCase()
const words = (term) => [...new Set(term.toLowerCase().split(' ').filter(Boolean))].slice(0, 5)

const field = (name) => ({ $ifNull: [`$${name}`, ''] })
const matches = (name, regex) => ({ $regexMatch: { input: field(name), regex, options: 'i' } })

/**
 * Every word must appear in name, generic name, brand or sub title
 * ("napa 500" → Napa 500mg; "square para" → Paracetamol by Square).
 */
function searchFilter(term) {
  return {
    ...ACTIVE,
    $and: words(term).map((w) => {
      const rx = { $regex: escapeRegex(w), $options: 'i' }
      return { $or: [{ name: rx }, { genericName: rx }, { brand: rx }, { subTitle: rx }] }
    }),
  }
}

/**
 * Relevance score: exact / starts-with matches on the name rank first, then generic name, then brand.
 * In-stock products get a small boost so they show before out-of-stock ones.
 */
function scoreStage(term) {
  const q = escapeRegex(term)
  const exact = `^${q}$`
  const starts = `^${q}`
  const word = `(^|[\\s(/-])${q}`
  const rules = [
    [matches('name', exact), 100],
    [matches('name', starts), 85],
    [matches('name', word), 75],
    [matches('name', q), 60],
    [matches('genericName', exact), 58],
    [matches('genericName', starts), 52],
    [matches('genericName', q), 42],
    [matches('brand', exact), 48],
    [matches('brand', starts), 38],
    [matches('brand', q), 30],
    [matches('subTitle', q), 15],
  ]
  const inStock = {
    $or: [
      { $gt: [{ $ifNull: ['$quantity', 0] }, 0] },
      { $gt: [{ $max: { $ifNull: ['$variants.stock', [0]] } }, 0] },
    ],
  }
  return {
    $addFields: {
      _score: {
        $add: [
          { $max: rules.map(([cond, pts]) => ({ $cond: [cond, pts, 0] })) },
          { $cond: [inStock, 5, 0] },
        ],
      },
      _inStock: inStock,
      // which fields matched the search (for highlighting in the app)
      matchedIn: {
        $filter: {
          input: [
            { $cond: [matches('name', q), 'name', null] },
            { $cond: [matches('genericName', q), 'genericName', null] },
            { $cond: [matches('brand', q), 'brand', null] },
            { $cond: [matches('subTitle', q), 'subTitle', null] },
          ],
          cond: { $ne: ['$$this', null] },
        },
      },
    },
  }
}

const SORTS = {
  relevance: { _score: -1, name: 1, _id: 1 },
  price_asc: { newPrice: 1, _id: 1 },
  price_desc: { newPrice: -1, _id: -1 },
  name_asc: { name: 1, _id: 1 },
  newest: { createdAt: -1, _id: -1 },
}

/* ───────────── recording (Popular Searches) ───────────── */

// the same person searching the same word again within 10 minutes counts once
const recent = new Map()
const DEDUPE_MS = 10 * 60 * 1000
setInterval(() => {
  const now = Date.now()
  for (const [k, t] of recent) if (now - t > DEDUPE_MS) recent.delete(k)
}, DEDUPE_MS).unref()

function recordSearch(req, term, results) {
  const key = keyOf(term)
  if (key.length < 2) return
  const who = req.customer?._id ? String(req.customer._id) : req.ip
  const dedupe = `${who}|${key}`
  const now = Date.now()
  if (recent.has(dedupe) && now - recent.get(dedupe) < DEDUPE_MS) return
  recent.set(dedupe, now)
  SearchEvent.create({ key, term, results, customer: req.customer?._id || null }).catch(() => {})
}

/* ───────────── endpoints ───────────── */

/**
 * GET /api/search?q=napa&page=1&limit=20&sort=relevance|price_asc|price_desc|name_asc|newest
 *                &brand=Square&category=Pain%20%26%20Fever&inStock=true
 */
export async function searchProducts(req, res, next) {
  try {
    const term = cleanTerm(req.query.q ?? req.query.search)
    if (!term) {
      return res.status(400).json({ success: false, message: 'Type something to search (q is required)' })
    }
    const { page, limit, skip } = getPagination(req.query, { defaultLimit: 20 })
    const sortKey = SORTS[req.query.sort] ? req.query.sort : 'relevance'

    const match = searchFilter(term)
    const brand = cleanTerm(req.query.brand)
    if (brand) match.brand = { $regex: `^${escapeRegex(brand)}$`, $options: 'i' }
    const category = cleanTerm(req.query.category)
    if (category) match.category = { $regex: `^${escapeRegex(category)}$`, $options: 'i' }

    const pipeline = [{ $match: match }, scoreStage(term)]
    if (req.query.inStock === 'true') pipeline.push({ $match: { _inStock: true } })

    const [result] = await Product.aggregate([
      ...pipeline,
      {
        $facet: {
          items: [{ $sort: SORTS[sortKey] }, { $skip: skip }, { $limit: limit }, { $project: HIDDEN_FIELDS }],
          total: [{ $count: 'n' }],
          brands: [{ $group: { _id: '$brand', count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }, { $limit: 10 }],
        },
      },
    ])
    const totalItems = result.total[0]?.n || 0
    const items = (await withHealthConcern(result.items)).map(({ _score, _inStock, ...p }) => ({
      ...p,
      relevance: _score,
      inStock: _inStock,
    }))

    // only the first page counts as a new search (paging is the same search)
    if (page === 1) recordSearch(req, term, totalItems)

    res.json({
      success: true,
      query: term,
      data: items,
      pagination: buildPaginationMeta({ page, limit, totalItems }),
      sort: sortKey,
      // "filter by company" chips for this search
      filters: { brands: result.brands.filter((b) => b._id).map((b) => ({ name: b._id, count: b.count })) },
      message: totalItems ? undefined : `No products found for "${term}"`,
    })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/search/suggestions?q=pa&limit=6
 * While typing: top products + matching companies + generic names. Not recorded.
 */
export async function searchSuggestions(req, res, next) {
  try {
    const term = cleanTerm(req.query.q ?? req.query.search)
    const limit = Math.min(Math.max(Number(req.query.limit) || 6, 1), 15)
    if (!term) return res.json({ success: true, query: '', data: { products: [], brands: [], generics: [] } })

    const rx = { $regex: escapeRegex(term), $options: 'i' }
    const [products, brands, generics] = await Promise.all([
      Product.aggregate([
        { $match: searchFilter(term) },
        scoreStage(term),
        { $sort: SORTS.relevance },
        { $limit: limit },
        {
          $project: {
            _id: 1, productId: 1, name: 1, subTitle: 1, genericName: 1, brand: 1, image: 1,
            newPrice: 1, oldPrice: 1, matchedIn: 1, inStock: '$_inStock',
          },
        },
      ]),
      Brand.find({ ...ACTIVE, name: rx }).select('brandId name image -_id').sort({ name: 1 }).limit(5).lean(),
      Product.aggregate([
        { $match: { ...ACTIVE, genericName: rx } },
        { $group: { _id: { $toLower: '$genericName' }, name: { $first: '$genericName' }, count: { $sum: 1 } } },
        { $sort: { count: -1, name: 1 } },
        { $limit: 5 },
        { $project: { _id: 0, name: 1, count: 1 } },
      ]),
    ])

    res.json({ success: true, query: term, data: { products, brands, generics } })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/search/popular?limit=10&days=30
 * Most searched terms (searches that found products) in the last `days` days.
 * Until enough people have searched, the list is topped up from the catalog
 * (generic names and companies with the most products) — marked source: "catalog".
 */
export async function getPopularSearches(req, res, next) {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 30)
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 180)
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

    const searched = await SearchEvent.aggregate([
      { $match: { at: { $gte: since }, results: { $gt: 0 } } },
      { $sort: { at: -1 } },
      {
        $group: {
          _id: '$key',
          term: { $first: '$term' }, // latest spelling
          searches: { $sum: 1 },
          people: { $addToSet: { $ifNull: ['$customer', 'guest'] } },
          lastSearchedAt: { $first: '$at' },
        },
      },
      { $sort: { searches: -1, lastSearchedAt: -1 } },
      { $limit: limit },
    ])

    const data = searched.map((s) => ({
      term: s.term,
      searches: s.searches,
      lastSearchedAt: s.lastSearchedAt,
      source: 'searches',
    }))

    if (data.length < limit) {
      const taken = new Set(data.map((d) => d.term.toLowerCase()))
      const fromCatalog = await Product.aggregate([
        { $match: ACTIVE },
        {
          $facet: {
            generics: [
              { $match: { genericName: { $nin: ['', null] } } },
              { $group: { _id: { $toLower: '$genericName' }, term: { $first: '$genericName' }, count: { $sum: 1 } } },
              { $sort: { count: -1, term: 1 } },
              { $limit: limit },
            ],
            brands: [
              { $match: { brand: { $nin: ['', null] } } },
              { $group: { _id: { $toLower: '$brand' }, term: { $first: '$brand' }, count: { $sum: 1 } } },
              { $sort: { count: -1, term: 1 } },
              { $limit: limit },
            ],
          },
        },
      ])
      const { generics = [], brands = [] } = fromCatalog[0] || {}
      // alternate generic / company so the chips look mixed
      for (let i = 0; data.length < limit && (i < generics.length || i < brands.length); i += 1) {
        for (const c of [generics[i], brands[i]]) {
          if (c && data.length < limit && !taken.has(c._id)) {
            taken.add(c._id)
            data.push({ term: c.term, searches: 0, lastSearchedAt: null, source: 'catalog' })
          }
        }
      }
    }

    res.json({ success: true, days, data })
  } catch (error) {
    next(error)
  }
}

/**
 * GET /api/search/top-companies?limit=10&sort=products|name
 * Active brands that have active products. Open one with GET /api/products/brand/:brandId
 */
export async function getTopCompanies(req, res, next) {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50)
    const [counts, brands] = await Promise.all([
      Product.aggregate([
        { $match: { ...ACTIVE, brand: { $nin: ['', null] } } },
        { $group: { _id: { $toLower: '$brand' }, products: { $sum: 1 } } },
      ]),
      Brand.find(ACTIVE).select('brandId name image').lean(),
    ])
    const byName = new Map(counts.map((c) => [c._id, c.products]))
    let data = brands
      .map((b) => ({
        _id: b._id,
        brandId: b.brandId,
        name: b.name,
        image: b.image || '',
        productCount: byName.get(b.name.toLowerCase()) || 0,
      }))
      .filter((b) => b.productCount > 0)

    data.sort((a, b) =>
      req.query.sort === 'name' ? a.name.localeCompare(b.name) : b.productCount - a.productCount || a.name.localeCompare(b.name),
    )
    data = data.slice(0, limit)
    res.json({ success: true, data })
  } catch (error) {
    next(error)
  }
}
