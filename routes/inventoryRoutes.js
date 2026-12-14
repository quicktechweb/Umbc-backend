import { Router } from 'express'
import {
  adjustStock,
  getInventoryOptions,
  getItemLedger,
  getMovements,
  getStock,
  lookupItem,
} from '../controllers/inventoryController.js'
import { getLowStock } from '../controllers/lowStockController.js'

/**
 * /api/inventory — Inventory (All Stock, Stock Ledger, Stock Adjustment, Barcode In/Out,
 * Low Stock, Out of Stock). Every stock change is written to the Stock Ledger.
 * NOTE: like the other superadmin routes these are not behind auth yet.
 */
const router = Router()

router.get('/options', getInventoryOptions)
router.get('/stock', getStock) // ?search&category&brand&supplier&status=in|low|out&sort&page&limit
router.get('/alerts', getLowStock) // ?status=low|out|alerts — same as /api/products/low-stock
router.get('/lookup', lookupItem) // ?code=PRD-1001-V01 | PRD-1001 | SKU
router.get('/movements', getMovements) // ?from&to&type&source&item&search&page&limit
router.get('/items/:code/ledger', getItemLedger) // ?from&to&variant
router.post('/adjust', adjustStock) // manual adjustment & barcode in/out

export default router
