import mongoose from 'mongoose'

const segmentConfigSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    label: { type: String, required: true, trim: true },
    pct: { type: Number, required: true, min: 0, max: 100 },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true },
)

export default mongoose.model('SegmentConfig', segmentConfigSchema)
