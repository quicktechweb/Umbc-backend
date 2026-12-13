import mongoose from 'mongoose'

/**
 * Atomic sequence counters for human-readable ids (CAT-1001, …).
 * One document per sequence name; `$inc` is atomic, so two parallel
 * requests can never receive the same number.
 */
const counterSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true }, // sequence name, e.g. 'category'
    seq: { type: Number, default: 0 },
  },
  { versionKey: false },
)

const Counter = mongoose.model('Counter', counterSchema)

/** Returns the next number of a sequence (1, 2, 3 …). */
export async function getNextSequence(name) {
  const doc = await Counter.findOneAndUpdate(
    { _id: name },
    { $inc: { seq: 1 } },
    { new: true, upsert: true },
  )
  return doc.seq
}

/** Make sure the counter is at least `value` (used to sync with ids that already exist). */
export async function ensureSequenceAtLeast(name, value) {
  await Counter.updateOne({ _id: name }, { $max: { seq: value } }, { upsert: true })
}

export default Counter
