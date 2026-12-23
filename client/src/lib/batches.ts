/** Splits a list into runs of at most `size`, for endpoints that cap a request. */
export function batches<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error(`Invalid batch size: ${size}`);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The set minus `items`, as a new set. */
export function without<T>(set: ReadonlySet<T>, items: readonly T[]): Set<T> {
  const drop = new Set(items);
  return new Set(Array.from(set).filter((x) => !drop.has(x)));
}
