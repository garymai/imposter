export function sortSelfFirst(items, getId, myPlayerId) {
  if (!Array.isArray(items) || items.length <= 1 || !myPlayerId) {
    return Array.isArray(items) ? [...items] : [];
  }
  const idx = items.findIndex((item) => getId(item) === myPlayerId);
  if (idx <= 0) {
    return [...items];
  }
  return [items[idx], ...items.slice(0, idx), ...items.slice(idx + 1)];
}
