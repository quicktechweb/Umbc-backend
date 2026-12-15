import mongoose from 'mongoose'

/**
 * One search the customer submitted (GET /api/search). Used for "Popular Searches".
 * Live typing (suggestions) is NOT stored, so half-typed words never become popular.
 * Events expire after 180 days, so the popular list always reflects recent demand.
 */
const searchEventSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true, lowercase: true, maxlength: 60 }, // normalized term
    term: { type: String, required: true, trim: true, maxlength: 60 }, // as typed
    results: { type: Number, default: 0, min: 0 }, // products found
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    at: { type: Date, default: Date.now },
  },
  { versionKey: false },
)

searchEventSchema.index({ at: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 })
searchEventSchema.index({ at: -1, key: 1 })

export default mongoose.model('SearchEvent', searchEventSchema)
