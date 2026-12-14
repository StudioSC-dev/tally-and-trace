/** One CSV field (RFC 4180): quoted when it holds a comma, a quote, CR or LF, with inner quotes doubled. */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** A header and rows as CSV text, lines joined with CRLF and no trailing line break. */
export function toCsv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((line) => line.map(csvField).join(',')).join('\r\n')
}
