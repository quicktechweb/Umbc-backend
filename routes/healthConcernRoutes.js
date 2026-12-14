import { Router } from 'express'
import { getHealthConcernList, getHealthConcernDetails } from '../controllers/healthConcernController.js'

const router = Router()

// Top Health Concerns — type name, image, product count
router.get('/', getHealthConcernList)
router.get('/:id', getHealthConcernDetails) // :id = HC-1001 or Mongo _id

export default router
