/**
 * Frontend URL, route, and XML/SVG sanitization utilities.
 * Prevents javascript:/data:/vbscript: XSS, open redirects, URIError crashes, and SVG XML injection.
 */

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates an external link URL strictly allowing only http: and https: protocols.
 * Rejects javascript:, data:, vbscript:, file:, embedded credentials, and control characters.
 */
export function safeExternalUrl(raw: unknown, allowBareHost = false): string | null {
  if (typeof raw !== 'string') return null;
  let trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || hasControlChars(trimmed)) return null;

  if (allowBareHost && !trimmed.includes('://') && !trimmed.includes(':')) {
    trimmed = `https://${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Validates an internal SPA route path against open redirects (e.g. //evil.com or /\evil.com)
 * and dangerous URI schemes.
 */
export function safeInternalRoute(raw: unknown, fallback = '/cockpit'): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 256 ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    hasControlChars(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

/**
 * Safely decodes a URI component without throwing URIError on malformed percent-encoding.
 */
export function safeDecodeURIComponent(raw: string, fallback = ''): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return fallback || raw;
  }
}

/**
 * Escapes XML special characters to prevent SVG/XML markup injection when exporting SVG cards.
 */
export function escapeXml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
