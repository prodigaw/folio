export function isValidTickerSyntax(raw: string): boolean {
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(raw.trim().toUpperCase());
}
