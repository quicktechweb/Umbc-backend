import { Router } from 'express'
import {
  getDistricts,
  getDivisions,
  getLocations,
  getThanas,
  getUpazilas,
  searchLocations,
} from '../controllers/locationController.js'

/** Bangladesh locations (public) — division → district → upazila → thana, with lat/lng. */
const router = Router()

router.get('/', getLocations) // full tree (?division=)
router.get('/divisions', getDivisions)
router.get('/districts', getDistricts) // ?division=
router.get('/upazilas', getUpazilas) // ?district=
router.get('/thanas', getThanas) // ?upazila= &district=
router.get('/search', searchLocations) // ?q=&limit=

export default router
