/** Positions are measured in scroll-content coordinates, before browser clamping. */
export function questionTarget(
  positions: number[],
  scrollTop: number,
  direction: -1 | 1,
  cursor: number | null = null
): number | null {
  if (cursor !== null && cursor >= 0 && cursor < positions.length) {
    const next = cursor + direction
    return next >= 0 && next < positions.length ? next : null
  }
  if (direction === -1) {
    for (let i = positions.length - 1; i >= 0; i--) {
      if (positions[i] < scrollTop - 2) return i
    }
  } else {
    for (let i = 0; i < positions.length; i++) {
      if (positions[i] > scrollTop + 2) return i
    }
  }
  return null
}
