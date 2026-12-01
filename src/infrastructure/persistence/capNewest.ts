/** Keep the newest `cap` items, assuming `items` is ordered oldest -> newest. */
export function capNewest<T>(items: T[], cap: number): T[] {
  return items.slice(-cap)
}
