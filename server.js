import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import morgan from 'morgan'
import mongoose from 'mongoose'
import { connectDB } from './config/db.js'
import { notFound, errorHandler } from './middleware/errorMiddleware.js'

import authRoutes from './routes/authRoutes.js'
import branchRoutes from './routes/branchRoutes.js'
import productRoutes from './routes/productRoutes.js'
import orderRoutes from './routes/orderRoutes.js'
import expenseRoutes from './routes/expenseRoutes.js'
import investorRoutes from './routes/investorRoutes.js'
import dashboardRoutes from './routes/dashboardRoutes.js'
import catalogRoutes from './routes/catalogRoutes.js'
import reportRoutes from './routes/reportRoutes.js'
import customerRoutes from './routes/customerRoutes.js'
import settingsRoutes from './routes/settingsRoutes.js'
import locationRoutes from './routes/locationRoutes.js'
import healthConcernRoutes from './routes/healthConcernRoutes.js'
import supplierRoutes from './routes/supplierRoutes.js'
import supplierPaymentRoutes from './routes/supplierPaymentRoutes.js'
import purchaseRoutes from './routes/purchaseRoutes.js'
import inventoryRoutes from './routes/inventoryRoutes.js'
import accountRoutes from './routes/accountRoutes.js'
import adminOrderRoutes from './routes/adminOrderRoutes.js'
import searchRoutes from './routes/searchRoutes.js'
import adminCustomerRoutes from './routes/adminCustomerRoutes.js'
import hrRoutes from './routes/hrRoutes.js'
import { ensureOwnerAccount } from './controllers/staffAuthController.js'
import { migrateCustomerStatuses } from './controllers/adminCustomerController.js'
import { migrateLegacyOrderStatuses } from './controllers/adminOrderController.js'
import { recalcAllSuppliers } from './services/supplierLedger.js'
import { seedOpeningMovements } from './services/stockService.js'
import { rebuildLedger } from './services/accountLedger.js'
import { syncProductVariantIds } from './controllers/productController.js'
import { getFirebaseMessaging } from './utils/firebase.js'
import { seedDefaultMedicineTypes, syncCatalogIds } from './controllers/catalogController.js'

dotenv.config()

const app = express()
const PORT = process.env.PORT || 5000

const allowedOrigins = (process.env.CLIENT_URLS || 'http://localhost:5173,http://localhost:5174')
  .split(',')
  .map((o) => o.trim())

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true)
      }
      return callback(null, true)
    },
    credentials: true,
  }),
)

app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true }))
if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'))
}

app.get('/', (req, res) => {
  const dbState = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
  res.json({
    success: true,
    service: 'UMBC Unified Backend (SuperAdmin + POS)',
    server: 'running',
    mongodb: dbState,
    database: mongoose.connection.name || null,
    timestamp: new Date().toISOString(),
  })
})

app.get('/api/health', (req, res) => {
  const dbState = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
  res.json({
    success: true,
    service: 'UMBC Unified Backend (SuperAdmin + POS)',
    server: 'running',
    mongodb: dbState,
    database: mongoose.connection.name || null,
    timestamp: new Date().toISOString(),
  })
})

app.use('/api/auth', authRoutes)
app.use('/api/branches', branchRoutes)
app.use('/api/products', productRoutes)
app.use('/api/search', searchRoutes) // product search, suggestions, popular searches, top companies
app.use('/api/orders', orderRoutes)
app.use('/api/expenses', expenseRoutes)
app.use('/api/investors', investorRoutes)
app.use('/api/dashboard', dashboardRoutes)
app.use('/api/catalog', catalogRoutes)
app.use('/api/reports', reportRoutes)
app.use('/api/customers', customerRoutes) // mobile app sign-up / login
app.use('/api/health-concerns', healthConcernRoutes) // type name + image + product count
app.use('/api/settings', settingsRoutes) // delivery zones, VAT
app.use('/api/locations', locationRoutes) // Bangladesh division → district → upazila → thana (lat/lng)
app.use('/api/suppliers', supplierRoutes) // suppliers + balance + statement
app.use('/api/supplier-payments', supplierPaymentRoutes) // due payments to suppliers
app.use('/api/purchases', purchaseRoutes) // purchase entry / list (stock in)
app.use('/api/inventory', inventoryRoutes) // all stock, ledger, adjustment, barcode, alerts
app.use('/api/accounts', accountRoutes) // cash flow, expenses, payment accounts, revenue, bKash logs
app.use('/api/admin/customers', adminCustomerRoutes) // superadmin › All Users (approve / deactivate app customers)
app.use('/api/admin/orders', adminOrderRoutes) // superadmin order reports (app orders)
app.use('/api/admin', hrRoutes) // Users & Employees: staff login, staff, roles, departments, salary sheet

app.use(notFound)
app.use(errorHandler)

connectDB().then(async () => {
  await seedDefaultMedicineTypes().catch((err) =>
    console.error('Medicine type seed failed:', err.message),
  )
  await syncCatalogIds().catch((err) =>
    console.error('Catalog id sync failed:', err.message),
  )
  await syncProductVariantIds().catch((err) =>
    console.error('Variant id sync failed:', err.message),
  )
  await migrateCustomerStatuses().catch((err) => console.error('Customer status migration failed:', err.message))
  await ensureOwnerAccount().catch((err) => console.error('Super Admin setup failed:', err.message))
  await migrateLegacyOrderStatuses().catch((err) =>
    console.error('Order status migration failed:', err.message),
  )
  await recalcAllSuppliers().catch((err) =>
    console.error('Supplier balance sync failed:', err.message),
  )
  await seedOpeningMovements().catch((err) =>
    console.error('Stock ledger opening sync failed:', err.message),
  )
  await rebuildLedger().catch((err) => console.error('Money ledger sync failed:', err.message))
  getFirebaseMessaging() // logs whether push notifications are ON or OFF
  app.listen(PORT, () => {
    console.log(`UMBC Backend running on http://localhost:${PORT}`)
  })
})
