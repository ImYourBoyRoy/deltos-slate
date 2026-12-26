/** Heading anchors as github.com (and the native renderer) make them. */

/** `A & B` → `a--b`: lower-case, drop punctuation, each space becomes a dash. */
export function githubSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replaceAll(' ', '-');
}

/** One slugger per document: repeated headings become `same`, `same-1`, `same-2`. */
export function createSlugger(): (text: string) => string {
  const taken = new Set(['']);
  const nextSuffix = new Map<string, number>();
  return (text) => {
    const base = githubSlug(text);
    let suffix = nextSuffix.get(base) ?? 0;
    let slug = suffix ? `${base}-${suffix}` : base;
    while (taken.has(slug)) {
      suffix += 1;
      slug = `${base}-${suffix}`;
    }
    taken.add(slug);
    nextSuffix.set(base, suffix + 1);
    return slug;
  };
}
