import { Router } from 'express'
import {
  createSupplierPayment,
  deleteSupplierPayment,
  getSupplierPayments,
} from '../controllers/supplierController.js'

const router = Router()

router.get('/', getSupplierPayments) // ?page&limit&search&supplier&account&source&from&to
router.post('/', createSupplierPayment)
router.delete('/:id', deleteSupplierPayment) // :id = SPAY-1001 or Mongo _id

export default router
