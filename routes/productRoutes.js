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
} from '../controllers/productController.js'
import { protect, authorize, optionalProtect, resolveBranchScope } from '../middleware/authMiddleware.js'

const router = Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } })

// Product catalog & bulk import (works with SuperAdmin UI + JWT)
router.get('/', optionalProtect, getProducts)
router.post('/', optionalProtect, createProduct)
router.post('/bulk-import', optionalProtect, upload.single('file'), bulkImportProducts)
router.put('/:id', optionalProtect, updateProduct)
router.delete('/:id', optionalProtect, deleteProduct)

// Multi-branch Stock endpoints
router.get('/stock', protect, resolveBranchScope, getBranchStock)
router.post('/stock/adjust', protect, resolveBranchScope, adjustBranchStock)
router.post('/stock/transfer', protect, authorize('superadmin'), transferStock)

// Single Product Details (by MongoDB _id or PRD-XXXX)
router.get('/:id', optionalProtect, getProductById)

export default router
