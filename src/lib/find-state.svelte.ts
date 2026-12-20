import { findMatches } from './find';
import type { TextSelection } from './formatting';

/**
 * Find-in-document state. The match list is derived from the authoritative
 * source supplied by `getSource`, so it never holds a second copy of the text.
 */
export class FindState {
  show = $state(false);
  query = $state('');
  replacement = $state('');
  caseSensitive = $state(false);
  index = $state(0);
  readonly #getSource: () => string | undefined;

  constructor(getSource: () => string | undefined) {
    this.#getSource = getSource;
  }

  matches: TextSelection[] = $derived.by(() => {
    const source = this.#getSource();
    return this.show && source !== undefined
      ? findMatches(source, this.query, { caseSensitive: this.caseSensitive })
      : [];
  });

  activeIndex: number = $derived(this.matches.length ? Math.min(this.index, this.matches.length - 1) : 0);
  activeMatch: TextSelection | null = $derived(this.matches[this.activeIndex] ?? null);

  /** Show the bar, seeding the query from a selection when none is typed yet. */
  open(selectedText?: string): void {
    if (!this.query && selectedText) this.query = selectedText;
    this.show = true;
    this.index = 0;
  }

  close(): void {
    this.show = false;
  }

  setQuery(value: string): void {
    this.query = value;
    this.index = 0;
  }

  setCaseSensitive(value: boolean): void {
    this.caseSensitive = value;
    this.index = 0;
  }

  move(direction: 1 | -1): void {
    const count = this.matches.length;
    if (!count) return;
    this.index = (this.activeIndex + direction + count) % count;
  }
}
