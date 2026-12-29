/**
 * Paging is opt-in: a list is cut into pages only when the caller sends `page`, so dropdowns,
 * order forms and totals that need the whole list keep getting it.
 */
export const pageParams = (query: { page?: unknown; limit?: unknown }) => {
  if (query.page === undefined) return null;
  const page = Math.max(1, Math.floor(Number(query.page)) || 1);
  const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit)) || 10));
  return { page, limit, skip: (page - 1) * limit };
};

export const pageMeta = (total: number, { page, limit }: { page: number; limit: number }) => ({
  page,
  limit,
  total,
  totalPages: Math.ceil(total / limit) || 1,
});

/** Cuts a list already filtered in memory. A page past the end returns the last one, so a list that emptied steps back. */
export const slicePage = <T>(rows: T[], paging: { page: number; limit: number }) => {
  const page = Math.min(paging.page, pageMeta(rows.length, paging).totalPages);
  const skip = (page - 1) * paging.limit;
  return { rows: rows.slice(skip, skip + paging.limit), skip, meta: pageMeta(rows.length, { page, limit: paging.limit }) };
};
