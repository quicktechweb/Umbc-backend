import { Router } from 'express'
import { getAdminCustomer, getAdminCustomers, updateCustomerStatus } from '../controllers/adminCustomerController.js'

const router = Router()

router.get('/', getAdminCustomers) // ?status=Pending|Active|Inactive|Rejected&search&sort&page&limit
router.get('/:id', getAdminCustomer) // :id = USR-1001 or Mongo _id
router.patch('/:id/status', updateCustomerStatus) // { status, note }

export default router
