/**
 * A calm, short "when" for the library: "just now", "12 min ago", "3 h ago",
 * "yesterday", "5 d ago", then a plain date. Seconds since the epoch in, text
 * out; 0 (never opened) gives an empty string so callers can omit it.
 */
export function formatLastOpened(openedSeconds: number, nowSeconds = Math.floor(Date.now() / 1000), locale?: string): string {
  if (!Number.isFinite(openedSeconds) || openedSeconds <= 0) return '';
  const elapsed = Math.max(0, nowSeconds - openedSeconds);
  if (elapsed < 60) return 'just now';
  const minutes = Math.floor(elapsed / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} d ago`;
  return new Date(openedSeconds * 1000).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}
