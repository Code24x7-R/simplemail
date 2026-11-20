/** Count labels for badges: 99+ is the conventional overflow label. */
export function badgeLabel(count: number): string {
  const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  return value > 99 ? '99+' : String(value)
}
