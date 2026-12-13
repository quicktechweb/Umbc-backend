import { getNextSequence, ensureSequenceAtLeast } from '../Counter.js'

/**
 * Mongoose plugin: unique, human-readable, auto-generated ids.
 *
 *   schema.plugin(autoIdPlugin, { field: 'brandId', prefix: 'BRD-', sequence: 'brand' })
 *   → BRD-1001, BRD-1002 …
 *
 * - The id is assigned by the server on create; a client-sent value is ignored.
 * - Numbers come from an atomic counter, so parallel requests never collide.
 * - Ids are never reused after a delete.
 * - Model.syncAutoIds() back-fills documents created before the plugin existed.
 */
export default function autoIdPlugin(schema, { field, prefix, sequence, start = 1000 }) {
  schema.add({
    [field]: { type: String, unique: true, sparse: true, uppercase: true, trim: true },
  })

  const format = (seq) => `${prefix}${start + seq}`
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')
  const pattern = new RegExp(`^${escaped}(\\d+)$`, 'i')

  // Never trust an id sent by the client on create
  schema.pre('validate', async function assignAutoId(next) {
    try {
      if (this.isNew) this[field] = undefined
      if (!this[field]) this[field] = format(await getNextSequence(sequence))
      next()
    } catch (error) {
      next(error)
    }
  })

  schema.statics.syncAutoIds = async function syncAutoIds() {
    const withIds = await this.find({ [field]: { $nin: [null, ''] } }, { [field]: 1 }).lean()
    let maxSeq = 0
    withIds.forEach((doc) => {
      const m = pattern.exec(doc[field] || '')
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]) - start)
    })
    await ensureSequenceAtLeast(sequence, maxSeq)

    const missing = await this.find({ [field]: { $in: [null, ''] } }).sort({ createdAt: 1, _id: 1 })
    for (const doc of missing) {
      doc[field] = format(await getNextSequence(sequence))
      await doc.save()
    }
    return missing.length
  }

  /** Query that matches either a Mongo _id or this auto id (e.g. BRD-1001). */
  schema.statics.idLookup = function idLookup(id = '') {
    const value = String(id).trim()
    return /^[a-f\d]{24}$/i.test(value) ? { _id: value } : { [field]: value.toUpperCase() }
  }
}
