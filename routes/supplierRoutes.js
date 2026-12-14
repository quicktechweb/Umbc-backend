import { Router } from 'express'
import {
  createSupplier,
  createSupplierPayment,
  deleteSupplier,
  getSupplierById,
  getSupplierStatement,
  getSuppliers,
  updateSupplier,
} from '../controllers/supplierController.js'

const router = Router()

// :id = SUP-1001 or Mongo _id
router.get('/', getSuppliers) // ?page&limit&search&status&hasDue&sort  |  ?all=true
router.post('/', createSupplier)
router.get('/:id/statement', getSupplierStatement) // ?from=YYYY-MM-DD&to=YYYY-MM-DD
router.post('/:id/payments', createSupplierPayment)
router.get('/:id', getSupplierById)
router.put('/:id', updateSupplier)
router.delete('/:id', deleteSupplier)

export default router
