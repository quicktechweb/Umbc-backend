import { Router } from 'express'
import {
  getAllCatalog,
  getCategories,
  getCategoryById,
  getSubCategories,
  getChildCategories,
  getBrands,
  getSuppliers,
  createCategory,
  updateCategory,
  deleteCategory,
  createSubCategory,
  updateSubCategory,
  deleteSubCategory,
  createChildCategory,
  updateChildCategory,
  deleteChildCategory,
  createBrand,
  updateBrand,
  deleteBrand,
  createSupplier,
  getMedicineTypes,
  createMedicineType,
  updateMedicineType,
  deleteMedicineType,
  getHealthConcerns,
  getHealthConcernById,
  createHealthConcern,
  updateHealthConcern,
  deleteHealthConcern,
} from '../controllers/catalogController.js'

const router = Router()

router.get('/all', getAllCatalog)

router.get('/categories', getCategories)
router.post('/categories', createCategory)
router.get('/categories/:id', getCategoryById) // :id = Mongo _id or CAT-1001
router.put('/categories/:id', updateCategory)
router.delete('/categories/:id', deleteCategory)

router.get('/subcategories', getSubCategories)
router.post('/subcategories', createSubCategory)
router.put('/subcategories/:id', updateSubCategory)
router.delete('/subcategories/:id', deleteSubCategory)

router.get('/childcategories', getChildCategories)
router.post('/childcategories', createChildCategory)
router.put('/childcategories/:id', updateChildCategory)
router.delete('/childcategories/:id', deleteChildCategory)

router.get('/brands', getBrands)
router.post('/brands', createBrand)
router.put('/brands/:id', updateBrand)
router.delete('/brands/:id', deleteBrand)

router.get('/suppliers', getSuppliers)
router.post('/suppliers', createSupplier)

// Medicine / packaging types for product variants (Carton, Box, Strip …)
router.get('/medicine-types', getMedicineTypes)
router.post('/medicine-types', createMedicineType)
router.put('/medicine-types/:id', updateMedicineType)
router.delete('/medicine-types/:id', deleteMedicineType)

// Top Health Concerns — :id = HC-1001 or Mongo _id
router.get('/health-concerns', getHealthConcerns)
router.post('/health-concerns', createHealthConcern)
router.get('/health-concerns/:id', getHealthConcernById)
router.put('/health-concerns/:id', updateHealthConcern)
router.delete('/health-concerns/:id', deleteHealthConcern)

export default router
