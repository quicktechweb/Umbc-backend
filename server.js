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
import customerRoutes from './routes/customerRoutes.js'
import settingsRoutes from './routes/settingsRoutes.js'
import { syncProductVariantIds } from './controllers/productController.js'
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
app.use('/api/orders', orderRoutes)
app.use('/api/expenses', expenseRoutes)
app.use('/api/investors', investorRoutes)
app.use('/api/dashboard', dashboardRoutes)
app.use('/api/catalog', catalogRoutes)
app.use('/api/customers', customerRoutes) // mobile app sign-up / login
app.use('/api/settings', settingsRoutes) // delivery zones, VAT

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
  app.listen(PORT, () => {
    console.log(`UMBC Backend running on http://localhost:${PORT}`)
  })
})
