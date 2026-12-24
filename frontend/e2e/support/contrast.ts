/** WCAG contrast of two opaque `rgb(r, g, b)` colours, as getComputedStyle reports them. */
export function contrast(a: string, b: string): number {
  const luminance = (colour: string): number => {
    const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(colour)
    if (!m) throw new Error(`not an opaque colour: ${colour}`)
    const [r, g, b2] = m.slice(1).map((n) => {
      const c = Number(n) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2
  }
  const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (hi + 0.05) / (lo + 0.05)
}
