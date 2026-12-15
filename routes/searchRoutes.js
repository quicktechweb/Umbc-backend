import { Router } from 'express'
import rateLimit from '../utils/rateLimit.js'
import { getPopularSearches, getTopCompanies, searchProducts, searchSuggestions } from '../controllers/searchController.js'

const router = Router()

// public (no login needed) — limited per IP so nobody can flood search / Popular Searches
const searchLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: 'Too many searches. Please wait a moment.' })

router.get('/', searchLimiter, searchProducts) // ?q=napa&page&limit&sort&brand&category&inStock
router.get('/suggestions', searchLimiter, searchSuggestions) // ?q=pa&limit=6  (while typing)
router.get('/popular', getPopularSearches) // ?limit=10&days=30
router.get('/top-companies', getTopCompanies) // ?limit=10&sort=products|name

export default router
