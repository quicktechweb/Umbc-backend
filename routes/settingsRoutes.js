import { Router } from 'express'
import { getChargeSettings, updateChargeSettings } from '../controllers/settingsController.js'

const router = Router()

// Delivery zones and VAT
router.get('/charges', getChargeSettings)
router.put('/charges', updateChargeSettings)

export default router
