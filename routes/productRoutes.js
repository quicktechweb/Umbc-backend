import { Router } from 'express'
import multer from 'multer'
import {
  getProducts,
  getProductById,
  createProduct,
  bulkImportProducts,
  updateProduct,
  deleteProduct,
  getBranchStock,
  adjustBranchStock,
  transferStock,
  getProductByVariantId,
  getProductsByCategory,
  getProductsByHealthConcern,
  getProductsByBrand,
} from '../controllers/productController.js'
import { getLowStock, updateLowStockAlert } from '../controllers/lowStockController.js'
import { protect, authorize, optionalProtect, resolveBranchScope } from '../middleware/authMiddleware.js'

const router = Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })

// Product catalog & bulk import (works with SuperAdmin UI + JWT)
router.get('/', optionalProtect, getProducts)
router.post('/', optionalProtect, createProduct)
router.post('/bulk-import', optionalProtect, upload.single('file'), bulkImportProducts)
router.put('/:id', optionalProtect, updateProduct)
router.delete('/:id', optionalProtect, deleteProduct)

// Low stock alerts — ?status=alerts|low|out&search&category&brand&supplier&sort&page&limit
router.get('/low-stock', optionalProtect, getLowStock)
router.patch('/:id/low-stock-alert', optionalProtect, updateLowStockAlert)

// Multi-branch Stock endpoints
router.get('/stock', protect, resolveBranchScope, getBranchStock)
router.post('/stock/adjust', protect, resolveBranchScope, adjustBranchStock)
router.post('/stock/transfer', protect, authorize('superadmin'), transferStock)

// Products of one category (paginated) — :categoryId = CAT-1001 or Mongo _id
router.get('/category/:categoryId', optionalProtect, getProductsByCategory)

// Products of one brand (paginated) — :brandId = BRD-1001 or Mongo _id
router.get('/brand/:brandId', optionalProtect, getProductsByBrand)

// Products of one Top Health Concern (paginated) — :healthConcernId = HC-1001 or Mongo _id
router.get('/health-concern/:healthConcernId', optionalProtect, getProductsByHealthConcern)

// Variant lookup by unique variant id (e.g. PRD-1001-V02)
router.get('/variants/:variantId', optionalProtect, getProductByVariantId)

// Single Product Details (by MongoDB _id or PRD-XXXX)
router.get('/:id', optionalProtect, getProductById)

export default router
