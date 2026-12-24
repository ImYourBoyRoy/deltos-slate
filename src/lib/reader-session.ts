/**
 * One reading session: the behaviour of the rendered reader for one open
 * document, independent of Svelte so it can be tested against jsdom.
 *
 * It owns, for the mounted article:
 *  - the reading position (remember, restore, "continue" decision),
 *  - scroll progress and the heading under the reading line (scroll-spy),
 *  - view-only heading folds (never written to the Markdown source),
 *  - smooth, motion-aware navigation that opens folded sections on demand.
 *
 * Persistence goes through `reading-store` (Rust owns the stored state).
 */
import { cssAttributeValue } from './app-dom';
import { createPace, runSteps, runStepsSliced, type Steps } from './cooperative';
import { restoreFootnoteAnchorsSteps } from './footnotes';
import {
  applyFolds,
  applyFoldsSteps,
  allFoldableIds,
  decorateFoldableHeadingsSteps,
  foldableHeadings,
  revealFolds,
  toggleFold,
  topLevelBlocks,
  topLevelBlocksSteps,
} from './heading-collapse';
import {
  READER_NAVIGATING_ATTRIBUTE,
  READING_LINE_PX,
  captureReadingPosition,
  readingBlocksSteps,
  findScroller,
  isFarFromTop,
  isHeadingBlock,
  isNearTop,
  lastRenderedAtOrAbove,
  readingBlocks,
  resolveReadingPosition,
  samePosition,
  scrollFraction,
  type ReadingPosition,
} from './reading-position';
import { loadReadingState, saveReadingState, touchReadingState } from './reading-store';
import { scrollDestination, type ReaderAction } from './reader-keys';

export interface ReaderSnapshot {
  progress: number;
  activeHeading: string | undefined;
  foldableCount: number;
  foldedCount: number;
  canContinue: boolean;
}

export interface ReaderSessionOptions {
  documentId: string;
  /** Stable identity for persistence; empty for an unsaved document. */
  path: string;
  /** Visual editing on: folds are suspended and nothing is decorated. */
  isEditable: () => boolean;
  onChange: (snapshot: ReaderSnapshot) => void;
  reducedMotion?: () => boolean;
  /** An unencrypted (http:) link was activated; the shell confirms before opening it. */
  onInsecureLink?: (url: string) => void;
}

const SAVE_DELAY_MS = 600;
/** Articles with more top-level blocks than this are decorated in time slices. */
const SLICED_DECORATION_BLOCKS = 400;
const PIN_WINDOW_MS = 1600;
/** In-session positions per document id, so a tab switch resumes silently. */
const sessionPositions = new Map<string, { position: ReadingPosition; folded: string[] }>();
const SESSION_LIMIT = 48;

function rememberSession(id: string, value: { position: ReadingPosition; folded: string[] }): void {
  sessionPositions.delete(id);
  sessionPositions.set(id, value);
  while (sessionPositions.size > SESSION_LIMIT) {
    const oldest = sessionPositions.keys().next().value;
    if (oldest === undefined) break;
    sessionPositions.delete(oldest);
  }
}

export function forgetSessionPositionsForTests(): void {
  sessionPositions.clear();
  silentResumeUntil = 0;
}

/** How long after launch a resumed document may return silently to its remembered place. */
const SILENT_RESUME_WINDOW_MS = 20_000;
let silentResumeUntil = 0;

/**
 * The app is bringing the reader back after its process ended: the next document that mounts
 * returns straight to the remembered position instead of offering "Continue where you left off".
 * One shot, and only for a short window, so it can never leak into an ordinary open.
 */
export function armSilentResume(): void {
  silentResumeUntil = Date.now() + SILENT_RESUME_WINDOW_MS;
}

function takeSilentResume(): boolean {
  const armed = Date.now() < silentResumeUntil;
  silentResumeUntil = 0;
  return armed;
}

/** The article's reading blocks and the headings among them, valid while the article is unchanged. */
interface BlockIndex {
  host: HTMLElement;
  key: string;
  blocks: HTMLElement[];
  headings: HTMLElement[];
}

export class ReaderSession {
  readonly #options: ReaderSessionOptions;
  #index: BlockIndex | null = null;
  #mountSeq = 0;
  #host: HTMLElement | null = null;
  #scroller: HTMLElement | null = null;
  #folded = new Set<string>();
  #foldsLoaded = false;
  #loading: Promise<void> | null = null;
  #destroyed = false;
  /** Saving starts once the user (or a restore) has chosen where they are. */
  #armed = false;
  #pending: ReadingPosition | null = null;
  #dirty = false;
  #lastSaved: ReadingPosition | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  #frame: number | undefined;
  #pinUntil = 0;
  #pinned: ReadingPosition | null = null;
  #resizeObserver: ResizeObserver | undefined;
  #detach: Array<() => void> = [];
  #snapshot: ReaderSnapshot = { progress: 0, activeHeading: undefined, foldableCount: 0, foldedCount: 0, canContinue: false };
  #restoredOnce = false;
  #published = false;

  constructor(options: ReaderSessionOptions) {
    this.#options = options;
  }

  get host(): HTMLElement | null { return this.#host; }
  get folded(): ReadonlySet<string> { return this.#folded; }

  // ------------------------------------------------------------------ mount

  /** Call after every render of the article (first mount and re-renders). */
  async mount(host: HTMLElement): Promise<void> {
    if (this.#destroyed) return;
    const changed = host !== this.#host;
    this.#host = host;
    this.#index = null;
    const sequence = ++this.#mountSeq;
    if (changed) {
      this.#detachListeners();
      this.#scroller = findScroller(host);
      this.#attach(host);
    }
    if (this.#options.path && !this.#foldsLoaded) {
      this.#loading ??= this.#loadSaved();
      await this.#loading;
      if (this.#destroyed || this.#host !== host) return;
    }
    await this.#decorate(host, sequence);
    if (this.#destroyed || this.#host !== host || sequence !== this.#mountSeq) return;
    // The block/heading index of a very large article is built in slices now,
    // so neither the restore below nor the first scroll frame pays for it.
    if (this.#isLarge(host)) await this.#warmIndex(host);
    if (this.#destroyed || this.#host !== host || sequence !== this.#mountSeq) return;
    if (!this.#restoredOnce) {
      this.#restoredOnce = true;
      this.#restoreOnFirstMount();
    }
    this.#publish();
  }

  async #loadSaved(): Promise<void> {
    const saved = await loadReadingState(this.#options.path);
    this.#foldsLoaded = true;
    if (this.#destroyed) return;
    this.#folded = new Set(saved?.folded ?? []);
    this.#savedPosition = saved?.position ?? null;
    touchReadingState(this.#options.path);
  }

  #savedPosition: ReadingPosition | null = null;

  /** One pass over the article: footnote anchors, fold toggles, remembered folds. */
  *#decorationSteps(host: HTMLElement): Steps<void> {
    // A freshly mounted article never carries fold artifacts, and edit-mode
    // renders are hot (every keystroke): do nothing there.
    if (this.#options.isEditable()) return;
    const blocks = yield* topLevelBlocksSteps(host);
    yield* restoreFootnoteAnchorsSteps(host, blocks);
    yield* decorateFoldableHeadingsSteps(host, blocks);
    // Folds that no longer match a heading drop out silently.
    const present = new Set(allFoldableIds(host, 6, blocks));
    this.#folded = new Set([...this.#folded].filter((id) => present.has(id)));
    yield* applyFoldsSteps(host, this.#folded, blocks);
  }

  async #decorate(host: HTMLElement, sequence: number): Promise<void> {
    if (this.#options.isEditable()) return;
    // A large article is decorated in time slices (no single long task); a
    // small one runs straight through, exactly as before.
    if (host.childElementCount > SLICED_DECORATION_BLOCKS || host.dataset.mountState === 'partial' || host.querySelector(':scope > [data-mount-chunk]')) {
      await runStepsSliced(this.#decorationSteps(host), createPace(), () => !this.#destroyed && this.#host === host && sequence === this.#mountSeq);
      return;
    }
    runSteps(this.#decorationSteps(host));
  }

  #restoreOnFirstMount(): void {
    const scroller = this.#scroller;
    const host = this.#host;
    if (!scroller || !host) {
      this.#armed = true;
      return;
    }
    const silent = takeSilentResume();
    const session = sessionPositions.get(this.#options.documentId);
    if (session) {
      // Same document, same session (tab switch): resume without asking.
      this.#applyPosition(session.position);
      this.#armed = true;
      return;
    }
    const saved = this.#savedPosition;
    if (!saved || isNearTop(saved)) {
      this.#armed = true;
      return;
    }
    if (silent) {
      // A relaunch after the process ended: the reader is simply back where they were.
      this.#applyPosition(saved);
      this.#armed = true;
      return;
    }
    const offset = resolveReadingPosition(scroller, this.#blocks(), saved);
    if (isFarFromTop(scroller, offset)) {
      // Offer to continue; do not overwrite the remembered place until the
      // reader chooses (continue, dismiss, or scrolling a screen away).
      this.#snapshot = { ...this.#snapshot, canContinue: true };
      this.#lastSaved = saved;
    } else this.#armed = true;
  }

  // --------------------------------------------------------------- listeners

  #attach(host: HTMLElement): void {
    const scroller = this.#scroller;
    const onScroll = () => this.#scheduleFrame();
    const onUserInput = () => { this.#pinUntil = 0; };
    const onClick = (event: MouseEvent) => this.#handleClick(event);
    if (scroller) {
      scroller.addEventListener('scroll', onScroll, { passive: true });
      for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) {
        scroller.addEventListener(type, onUserInput, { passive: true });
      }
      this.#detach.push(() => {
        scroller.removeEventListener('scroll', onScroll);
        for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) scroller.removeEventListener(type, onUserInput);
      });
    }
    // Capture: a click on a fold toggle must not also select the heading block.
    host.addEventListener('click', onClick, true);
    this.#detach.push(() => host.removeEventListener('click', onClick, true));
    if (typeof ResizeObserver !== 'undefined') {
      this.#resizeObserver = new ResizeObserver(() => this.#onLayoutChange());
      this.#resizeObserver.observe(host);
      this.#detach.push(() => this.#resizeObserver?.disconnect());
    }
  }

  #detachListeners(): void {
    this.#detach.forEach((fn) => fn());
    this.#detach = [];
  }

  #handleClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const toggle = target?.closest<HTMLElement>('.heading-fold');
    if (toggle && this.#host?.contains(toggle)) {
      event.preventDefault();
      event.stopPropagation();
      const id = toggle.closest<HTMLElement>('h1, h2, h3, h4, h5, h6')?.id;
      if (id) this.toggle(id);
      return;
    }
    const external = target?.closest<HTMLAnchorElement>('a[href^="http:" i]');
    if (external && this.#host?.contains(external) && this.#options.onInsecureLink && !this.#options.isEditable()) {
      event.preventDefault();
      event.stopPropagation();
      this.#options.onInsecureLink(external.href);
      return;
    }
    const anchor = target?.closest<HTMLAnchorElement>('a[href^="#"]');
    if (anchor && this.#host?.contains(anchor) && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0) {
      const fragment = anchor.getAttribute('href')?.slice(1) ?? '';
      if (fragment && this.navigateToFragment(fragment)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  }

  #onLayoutChange(): void {
    // Late images and re-wrapping move content under a restored position;
    // keep the reader on the same words until they take over scrolling.
    if (this.#host?.dataset.mountState === 'partial') {
      this.#scheduleFrame();
      return;
    }
    if (this.#pinned && Date.now() < this.#pinUntil && this.#scroller && this.#host) {
      const offset = resolveReadingPosition(this.#scroller, this.#blocks(), this.#pinned);
      if (offset !== null && Math.abs(offset - this.#scroller.scrollTop) > 2) this.#scroller.scrollTop = offset;
    }
    this.#scheduleFrame();
  }

  #scheduleFrame(): void {
    if (this.#frame !== undefined || this.#destroyed) return;
    const run = () => {
      this.#frame = undefined;
      this.#measure();
    };
    this.#frame = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(run) as unknown as number
      : (setTimeout(run, 16) as unknown as number);
  }

  // ----------------------------------------------------------------- measure

  /**
   * The reading blocks and headings of the article, computed once per render
   * (and again while a large article is still mounting). Every scroll frame
   * and every save asks for them, so a pass over thousands of blocks must not
   * repeat.
   */
  #blockIndex(): BlockIndex {
    const host = this.#host!;
    const key = this.#indexKey(host);
    const cached = this.#index;
    if (cached && cached.host === host && cached.key === key) return cached;
    const blocks = readingBlocks(host);
    const headings = blocks.filter((block) => isHeadingBlock(block) && block.id !== '');
    this.#index = { host, key, blocks, headings };
    return this.#index;
  }

  #isLarge(host: HTMLElement): boolean {
    return host.childElementCount > SLICED_DECORATION_BLOCKS || host.querySelector(':scope > [data-mount-chunk]') !== null;
  }

  #indexKey(host: HTMLElement): string {
    return `${host.dataset.mountState ?? ''}|${host.dataset.mountedBlocks ?? ''}|${host.childElementCount}`;
  }

  #warming: { host: HTMLElement; key: string; done: Promise<void> } | null = null;

  /** Build the index in time slices (once per article state); resolves when it is cached. */
  #warmIndex(host: HTMLElement): Promise<void> {
    const key = this.#indexKey(host);
    if (this.#index && this.#index.host === host && this.#index.key === key) return Promise.resolve();
    if (this.#warming && this.#warming.host === host && this.#warming.key === key) return this.#warming.done;
    const sequence = this.#mountSeq;
    const current = () => !this.#destroyed && this.#host === host && sequence === this.#mountSeq && this.#indexKey(host) === key;
    const done = (async () => {
      const blocks = await runStepsSliced(readingBlocksSteps(host), createPace(), current);
      if (blocks && current()) {
        this.#index = { host, key, blocks, headings: blocks.filter((block) => isHeadingBlock(block) && block.id !== '') };
      }
    })().finally(() => {
      if (this.#warming?.key === key && this.#warming.host === host) this.#warming = null;
    });
    this.#warming = { host, key, done };
    return done;
  }

  /** The cached index, or null while a large article's index is still being built (then a frame is rescheduled). */
  #readyIndex(): BlockIndex | null {
    const host = this.#host!;
    const cached = this.#index;
    if (cached && cached.host === host && cached.key === this.#indexKey(host)) return cached;
    if (!this.#isLarge(host)) return this.#blockIndex();
    void this.#warmIndex(host).then(() => this.#scheduleFrame());
    return null;
  }

  #cachedBlocks(host: HTMLElement): HTMLElement[] | null {
    const cached = this.#index;
    return cached && cached.host === host && cached.key === this.#indexKey(host) ? cached.blocks : null;
  }

  #blocks(): HTMLElement[] {
    return this.#host ? this.#blockIndex().blocks : [];
  }

  #headings(): HTMLElement[] {
    return this.#host ? this.#blockIndex().headings : [];
  }

  #measure(): void {
    const scroller = this.#scroller;
    const host = this.#host;
    if (!scroller || !host || this.#destroyed) return;
    const progress = scrollFraction(scroller);
    // While a large article is still mounting, only the scroll fraction is
    // cheap and meaningful; headings and the saved place wait for the finished
    // mount (which calls mount() and schedules a frame).
    if (host.dataset.mountState === 'partial') {
      this.#setSnapshot({ progress });
      return;
    }
    let active: string | undefined;
    const line = scroller.getBoundingClientRect().top + READING_LINE_PX + 1;
    const index = this.#readyIndex();
    if (!index) {
      this.#setSnapshot({ progress });
      return;
    }
    const headings = index.headings;
    const activeIndex = lastRenderedAtOrAbove(headings, (heading) => heading.getBoundingClientRect().top, line);
    if (activeIndex >= 0) active = headings[activeIndex]!.id;
    let canContinue = this.#snapshot.canContinue;
    if (canContinue && scroller.scrollTop > scroller.clientHeight) {
      // The reader started somewhere else: stop offering the old place.
      canContinue = false;
      this.#armed = true;
    }
    this.#setSnapshot({ progress, activeHeading: active, canContinue });
    if (this.#armed) this.#queueSave(scroller, host);
  }

  #queueSave(scroller: HTMLElement, host: HTMLElement): void {
    if (!this.#options.path) return;
    const raw = captureReadingPosition(scroller, this.#blocks());
    const next = raw && !isNearTop(raw) ? raw : null;
    if (samePosition(next, this.#lastSaved)) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = undefined;
      this.#pending = null;
      return;
    }
    this.#pending = next;
    this.#dirty = true;
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  /** Write the pending position now (debounce expiry, tab change, teardown). */
  flush(): void {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    if (!this.#armed || !this.#options.path) return;
    const scroller = this.#scroller;
    const host = this.#host;
    let position = this.#pending;
    let known = this.#dirty;
    if (scroller && host && host.isConnected && host.getClientRects().length > 0) {
      // Read the live position: the last scroll frame may not have run yet.
      const raw = captureReadingPosition(scroller, this.#blocks());
      position = raw && !isNearTop(raw) ? raw : null;
      known = true;
    }
    this.#dirty = false;
    this.#pending = null;
    if (!known || samePosition(position, this.#lastSaved)) return;
    this.#lastSaved = position;
    if (position) rememberSession(this.#options.documentId, { position, folded: [...this.#folded] });
    else sessionPositions.delete(this.#options.documentId);
    saveReadingState(this.#options.path, position, [...this.#folded]);
  }

  #setSnapshot(next: Partial<ReaderSnapshot>): void {
    const merged = { ...this.#snapshot, ...next };
    const same = merged.progress === this.#snapshot.progress
      && merged.activeHeading === this.#snapshot.activeHeading
      && merged.foldableCount === this.#snapshot.foldableCount
      && merged.foldedCount === this.#snapshot.foldedCount
      && merged.canContinue === this.#snapshot.canContinue;
    this.#snapshot = merged;
    if (!same) this.#options.onChange(merged);
  }

  #publish(): void {
    const host = this.#host;
    const editable = this.#options.isEditable();
    this.#setSnapshot({
      foldableCount: host && !editable ? foldableHeadings(host, this.#cachedBlocks(host) ?? topLevelBlocks(host)).length : 0,
      foldedCount: editable ? 0 : this.#folded.size,
    });
    this.#scheduleFrame();
    if (!this.#published) {
      // The first mount always tells the subscriber where things stand.
      this.#published = true;
      this.#options.onChange(this.#snapshot);
    }
  }

  // ------------------------------------------------------------------- folds

  #applyAndSave(): void {
    const host = this.#host;
    if (!host) return;
    applyFolds(host, this.#folded);
    this.#publish();
    // A fold change is worth remembering even before the first scroll.
    this.#armed = true;
    if (this.#options.path) {
      saveReadingState(this.#options.path, this.#lastSaved ?? (this.#pending && !isNearTop(this.#pending) ? this.#pending : null), [...this.#folded]);
    }
  }

  toggle(id: string): void {
    if (this.#options.isEditable() || !this.#host) return;
    // Keep the toggled heading where it is on screen while content moves.
    const heading = this.#host.querySelector<HTMLElement>(`[id="${cssAttributeValue(id)}"]`);
    const scroller = this.#scroller;
    const before = heading && scroller ? heading.getBoundingClientRect().top : null;
    this.#folded = toggleFold(this.#folded, id);
    this.#applyAndSave();
    if (heading && scroller && before !== null) scroller.scrollTop += heading.getBoundingClientRect().top - before;
  }

  collapseAll(): void {
    const host = this.#host;
    if (!host || this.#options.isEditable()) return;
    // Collapse the shallowest level that has anything to fold: top-level
    // sections close, their sub-sections stay as they were.
    const headings = foldableHeadings(host);
    if (!headings.length) return;
    const shallowest = Math.min(...headings.map((heading) => Number(heading.tagName[1])));
    const ids = headings.filter((heading) => Number(heading.tagName[1]) <= shallowest + 1).map((heading) => heading.id);
    this.#folded = new Set(ids);
    this.#applyAndSave();
    if (this.#scroller) this.#scroller.scrollTop = 0;
  }

  expandAll(): void {
    if (!this.#host || this.#options.isEditable()) return;
    this.#folded = new Set();
    this.#applyAndSave();
  }

  /** Open every collapsed section that contains `element` (find, anchors, source jumps). */
  reveal(element: Element): boolean {
    const host = this.#host;
    if (!host || !host.contains(element) || this.#options.isEditable()) return false;
    const next = revealFolds(host, element, this.#folded);
    if (next.size === this.#folded.size) return false;
    this.#folded = next;
    this.#applyAndSave();
    return true;
  }

  // --------------------------------------------------------------- navigation

  #behavior(): ScrollBehavior {
    const reduced = this.#options.reducedMotion
      ? this.#options.reducedMotion()
      : typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    return reduced ? 'auto' : 'smooth';
  }

  #navigatingTimer: ReturnType<typeof setTimeout> | undefined;

  /** Tell the rendered view this scroll is deliberate for the next moment. */
  #markNavigating(): void {
    const host = this.#host;
    if (!host) return;
    host.setAttribute(READER_NAVIGATING_ATTRIBUTE, '');
    if (this.#navigatingTimer !== undefined) clearTimeout(this.#navigatingTimer);
    this.#navigatingTimer = setTimeout(() => {
      this.#navigatingTimer = undefined;
      host.removeAttribute(READER_NAVIGATING_ATTRIBUTE);
    }, 1200);
  }

  #scrollToElement(element: HTMLElement, behavior: ScrollBehavior): void {
    const scroller = this.#scroller;
    if (!scroller) {
      element.scrollIntoView({ behavior, block: 'start' });
      return;
    }
    const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - READING_LINE_PX;
    const range = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTo({ top: Math.max(0, Math.min(range, Math.round(top))), behavior });
  }

  /** Scroll a heading (by slug) to the reading line; opens folded ancestors. */
  scrollToHeading(slug: string, options: { focus?: boolean } = {}): boolean {
    const host = this.#host;
    if (!host) return false;
    const heading = host.querySelector<HTMLElement>(`[id="${cssAttributeValue(slug)}"]`);
    if (!heading) return false;
    this.reveal(heading);
    this.#pinUntil = 0;
    this.#markNavigating();
    this.#scrollToElement(heading, this.#behavior());
    if (options.focus) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    return true;
  }

  /** In-document `#fragment` link: heading, footnote or any element id. */
  navigateToFragment(fragment: string): boolean {
    const host = this.#host;
    if (!host || !fragment) return false;
    let decoded = fragment;
    try { decoded = decodeURIComponent(fragment); } catch { /* keep the raw fragment */ }
    const candidates = [decoded, `user-content-${decoded}`, decoded.replace(/^user-content-/, '')];
    for (const id of candidates) {
      const element = host.querySelector<HTMLElement>(`[id="${cssAttributeValue(id)}"]`);
      if (!element) continue;
      this.reveal(element);
      this.#pinUntil = 0;
      this.#markNavigating();
      this.#scrollToElement(element, this.#behavior());
      // Footnotes and other non-heading targets need focus for keyboard users.
      if (!/^H[1-6]$/.test(element.tagName)) {
        const hadTabindex = element.hasAttribute('tabindex');
        if (!hadTabindex) element.tabIndex = -1;
        element.focus({ preventScroll: true });
      }
      return true;
    }
    return false;
  }

  /** Jump to the remembered position (the "Continue where you left off" action). */
  continueReading(): void {
    const scroller = this.#scroller;
    const host = this.#host;
    const saved = this.#savedPosition;
    if (!scroller || !host || !saved) return;
    this.#applyPosition(saved);
    this.#armed = true;
    this.#setSnapshot({ canContinue: false });
  }

  /** The reader decided to stay at the top: stop offering and let saving resume. */
  dismissContinue(): void {
    this.#armed = true;
    this.#setSnapshot({ canContinue: false });
    this.#scheduleFrame();
  }

  #applyPosition(position: ReadingPosition): void {
    const scroller = this.#scroller;
    const host = this.#host;
    if (!scroller || !host) return;
    const offset = resolveReadingPosition(scroller, this.#blocks(), position);
    if (offset === null) return;
    scroller.scrollTop = offset;
    this.#pinned = position;
    this.#pinUntil = Date.now() + PIN_WINDOW_MS;
    this.#lastSaved = position;
    this.#scheduleFrame();
  }

  /** Keyboard scrolling and heading hops for read mode. Returns true when handled. */
  perform(action: ReaderAction): boolean {
    const scroller = this.#scroller;
    if (!scroller || !this.#host) return false;
    this.#pinUntil = 0;
    if (action === 'next-heading' || action === 'previous-heading') {
      // A binary search over heading positions: reading every heading's
      // geometry forced layout of the whole document.
      const base = scroller.getBoundingClientRect().top;
      const headings = this.#headings();
      const top = (heading: HTMLElement) => heading.getBoundingClientRect().top;
      const y = base + READING_LINE_PX;
      let target: HTMLElement | undefined;
      if (action === 'next-heading') {
        let index = lastRenderedAtOrAbove(headings, top, y + READING_LINE_PX) + 1;
        while (index < headings.length && headings[index]!.hasAttribute('data-fold-hidden')) index += 1;
        target = headings[index];
      } else {
        const index = lastRenderedAtOrAbove(headings, top, y - READING_LINE_PX - 0.01);
        target = headings[index];
      }
      if (!target) {
        if (action === 'previous-heading') scroller.scrollTo({ top: 0, behavior: this.#behavior() });
        return true;
      }
      this.#scrollToElement(target, this.#behavior());
      return true;
    }
    const destination = scrollDestination(action, scroller);
    if (destination === null) return false;
    // Single-line steps stay instant so a held key scrolls steadily.
    const behavior = action === 'line-down' || action === 'line-up' ? 'auto' : this.#behavior();
    scroller.scrollTo({ top: destination, behavior });
    return true;
  }

  // ----------------------------------------------------------------- teardown

  destroy(): void {
    if (this.#destroyed) return;
    this.flush();
    this.#destroyed = true;
    clearTimeout(this.#saveTimer);
    if (this.#navigatingTimer !== undefined) clearTimeout(this.#navigatingTimer);
    this.#host?.removeAttribute(READER_NAVIGATING_ATTRIBUTE);
    if (this.#frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.#frame);
    this.#detachListeners();
  }
}
