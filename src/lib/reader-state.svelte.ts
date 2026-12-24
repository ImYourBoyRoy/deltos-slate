/**
 * Shared reader state: what the reading runtime publishes (progress, read
 * time, active heading, fold counts) and the actions it exposes to commands,
 * the outline and the keyboard dialog. One small singleton keeps the shell
 * (`App.svelte`) from threading a dozen props through the document surface;
 * the runtime registers itself while a rendered document is mounted.
 */
import { formatMinutesLeft, formatProgress, formatReadingTime } from './reading-metrics';

export interface ReaderController {
  collapseAll(): void;
  expandAll(): void;
  /** Scroll a heading (by slug) to the reading line, opening folded sections. */
  scrollToHeading(slug: string, options?: { focus?: boolean }): boolean;
  /** Jump back to the remembered position (the "Continue" affordance). */
  continueReading(): void;
  dismissContinue(): void;
  /** Open any collapsed sections that contain `element` (find, source jumps). */
  reveal(element: Element): boolean;
}

/** Shell actions the reader's single-key shortcuts trigger. */
export interface ReaderHandlers {
  find?: () => void;
  outline?: () => void;
}

class ReaderState {
  /** Single-key shortcuts on/off (Settings). */
  keysEnabled = $state(true);
  shortcutsOpen = $state(false);
  /** An http: link waiting for the reader's confirmation. */
  pendingExternalLink = $state<string | null>(null);
  /** Slug of the heading under the reading line (scroll-spy). */
  activeHeading = $state<string | undefined>();
  /** 0..1 through the rendered document. */
  progress = $state(0);
  readMinutes = $state(0);
  foldableCount = $state(0);
  foldedCount = $state(0);
  /** A remembered position far from the top is waiting behind "Continue". */
  canContinue = $state(false);
  controller: ReaderController | null = null;
  handlers: ReaderHandlers = {};
  /** The element holding the active Find hit (exact text when known). */
  findTarget: Element | null = null;

  attach(controller: ReaderController): () => void {
    this.controller = controller;
    return () => {
      if (this.controller === controller) {
        this.controller = null;
        this.reset();
      }
    };
  }

  reset(): void {
    this.activeHeading = undefined;
    this.progress = 0;
    this.readMinutes = 0;
    this.foldableCount = 0;
    this.foldedCount = 0;
    this.canContinue = false;
  }

  /** "6 min read" at the start, "42% · 3 min left" while reading. */
  get summary(): string {
    const total = this.readMinutes;
    if (total <= 0) return '';
    const left = formatMinutesLeft(total, this.progress);
    return left ? `${formatProgress(this.progress)} · ${left}` : formatReadingTime(total);
  }

  get canFold(): boolean {
    return this.controller !== null && this.foldableCount > 0;
  }

  collapseAll(): void { this.controller?.collapseAll(); }
  expandAll(): void { this.controller?.expandAll(); }
  continueReading(): void { this.controller?.continueReading(); }
  dismissContinue(): void { this.controller?.dismissContinue(); }
  reveal(element: Element): boolean { return this.controller?.reveal(element) ?? false; }
  scrollToHeading(slug: string, options?: { focus?: boolean }): boolean {
    return this.controller?.scrollToHeading(slug, options) ?? false;
  }
}

export const reader = new ReaderState();
