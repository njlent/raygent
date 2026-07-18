export function sortNewestFirst<T extends { updatedAt: number }>(entries: T[]): T[] {
  return [...entries].sort((left, right) => right.updatedAt - left.updatedAt);
}
