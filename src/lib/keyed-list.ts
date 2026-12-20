/**
 * Build collision-free `{#each}` keys for lists whose natural identity may
 * repeat (duplicate links, issues without a map id, repeated snippets).
 *
 * The first occurrence keeps its base key; later occurrences gain an
 * occurrence suffix, so keys stay stable when unrelated items are inserted
 * elsewhere in the list.
 */
export function uniqueKeyed<T>(items: readonly T[], baseKey: (item: T) => string): { key: string; item: T }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = baseKey(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}\u0000#${count}`, item };
  });
}
