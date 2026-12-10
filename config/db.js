import dns from 'node:dns'
import mongoose from 'mongoose'

// Ensure SRV records for mongodb+srv:// resolve reliably on Windows networks
dns.setServers(['8.8.8.8', '1.1.1.1'])

export async function connectDB() {
  const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/umbc_db'
  try {
    const conn = await mongoose.connect(uri, {
      autoIndex: true,
    })
    console.log(`MongoDB connected: ${conn.connection.host} (${conn.connection.name})`)
    return conn
  } catch (error) {
    console.error('MongoDB connection failed:', error.message)
    process.exit(1)
  }
}
