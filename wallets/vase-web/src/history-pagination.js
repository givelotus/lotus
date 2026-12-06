export const HISTORY_PAGE_SIZE = 25;

export function paginatePayments(records, limit = HISTORY_PAGE_SIZE) {
  if (!Array.isArray(records)) {
    return { items: undefined, remaining: 0, hasMore: false };
  }
  const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : HISTORY_PAGE_SIZE;
  const items = records.slice(0, safeLimit);
  const remaining = Math.max(0, records.length - items.length);
  return { items, remaining, hasMore: remaining > 0 };
}

export function nextHistoryLimit(currentLimit, pageSize = HISTORY_PAGE_SIZE) {
  const safeSize = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : HISTORY_PAGE_SIZE;
  const safeCurrent = Number.isInteger(currentLimit) && currentLimit > 0 ? currentLimit : safeSize;
  return safeCurrent + safeSize;
}
