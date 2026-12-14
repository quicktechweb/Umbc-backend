import { Router } from 'express'
import {
  createPurchase,
  deletePurchase,
  getPurchaseById,
  getPurchaseOptions,
  getPurchases,
  searchPurchaseProducts,
} from '../controllers/purchaseController.js'

const router = Router()

router.get('/options', getPurchaseOptions)
router.get('/products', searchPurchaseProducts) // ?search=napa&limit=20
router.get('/', getPurchases) // ?page&limit&search&supplier&paymentStatus&from&to
router.post('/', createPurchase)
router.get('/:id', getPurchaseById) // :id = PUR-100001 or Mongo _id
router.delete('/:id', deletePurchase)

export default router
