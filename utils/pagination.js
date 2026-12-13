/**
 * Reusable pagination helpers for list endpoints.
 *
 * Query:   ?page=1&limit=12
 * Returns: { page, limit, skip } — page >= 1, 1 <= limit <= MAX_LIMIT
 */
export const DEFAULT_LIMIT = 12
export const MAX_LIMIT = 100

const toPositiveInt = (value, fallback) => {
  const n = Number.parseInt(value, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export function getPagination(query = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}) {
  const page = toPositiveInt(query.page, 1)
  const limit = Math.min(toPositiveInt(query.limit, defaultLimit), maxLimit)
  return { page, limit, skip: (page - 1) * limit }
}

/** Standard pagination meta returned with every paginated list. */
export function buildPaginationMeta({ page, limit, totalItems }) {
  const totalPages = Math.max(1, Math.ceil(totalItems / limit))
  return {
    page,
    limit,
    totalItems,
    totalPages,
    hasPrevPage: page > 1,
    hasNextPage: page < totalPages,
    prevPage: page > 1 ? page - 1 : null,
    nextPage: page < totalPages ? page + 1 : null,
  }
}

/** Escape user input before using it inside a RegExp (prevents invalid / malicious patterns). */
export const escapeRegex = (text = '') => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
