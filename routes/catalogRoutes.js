import { Router } from 'express'
import {
  getAllCatalog,
  getCategories,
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
} from '../controllers/catalogController.js'

const router = Router()

router.get('/all', getAllCatalog)

router.get('/categories', getCategories)
router.post('/categories', createCategory)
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

export default router
