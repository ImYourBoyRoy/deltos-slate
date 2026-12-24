<script lang="ts">
  /**
   * Renderless host for the reading session of the mounted document: it
   * creates one `ReaderSession` per document, hands it each render of the
   * article, publishes progress/fold state to the shared `reader` store, and
   * routes the single-key reader shortcuts. All behaviour lives in
   * `lib/reader-session.ts`; this file is only the Svelte lifecycle glue.
   */
  import { untrack } from 'svelte';
  import { mappedElementById } from '../lib/app-dom';
  import type { FindState } from '../lib/find-state.svelte';
  import { clearFindHighlights, paintFindHighlights } from '../lib/rendered-find';
  import { CHORD_TIMEOUT_MS, readerKeyAction, type ReaderAction } from '../lib/reader-keys';
  import { ReaderSession, type ReaderSnapshot } from '../lib/reader-session';
  import { reader } from '../lib/reader-state.svelte';
  import { createPace, runStepsSliced } from '../lib/cooperative';
  import { readingMetricsSteps } from '../lib/reading-metrics';

  interface Props {
    documentId: string;
    /** Stable identity for persistence; empty for an unsaved document. */
    path: string;
    source: string;
    /** The article element of the current render, and a counter bumped per render. */
    host: HTMLElement | null;
    renderTick: number;
    /** Visual editing is on (folds suspended, single keys off). */
    editing: boolean;
    /** The rendered reader is on screen. */
    visible: boolean;
    find: FindState;
    /** Map ids of every block with a hit / of the block holding the active hit. */
    findMapIds: string[];
    activeFindMapIds: string[];
  }

  let { documentId, path, source, host, renderTick, editing, visible, find, findMapIds, activeFindMapIds }: Props = $props();

  let session = $state.raw<ReaderSession>();
  let chordPending = false;
  let chordTimer: ReturnType<typeof setTimeout> | undefined;

  function publish(snapshot: ReaderSnapshot) {
    reader.progress = Math.round(snapshot.progress * 1000) / 1000;
    reader.activeHeading = snapshot.activeHeading;
    reader.foldableCount = snapshot.foldableCount;
    reader.foldedCount = snapshot.foldedCount;
    reader.canContinue = snapshot.canContinue;
  }

  // One session per document identity (and per saved path: Save As changes it).
  $effect(() => {
    const id = documentId;
    const identity = path;
    const next = new ReaderSession({
      documentId: id,
      path: identity,
      isEditable: () => untrack(() => editing),
      onChange: publish,
      onInsecureLink: (url) => { reader.pendingExternalLink = url; },
    });
    const detach = reader.attach({
      collapseAll: () => next.collapseAll(),
      expandAll: () => next.expandAll(),
      scrollToHeading: (slug, options) => next.scrollToHeading(slug, options),
      continueReading: () => next.continueReading(),
      dismissContinue: () => next.dismissContinue(),
      reveal: (element) => next.reveal(element),
    });
    session = next;
    return () => {
      next.destroy();
      detach();
      if (session === next) session = undefined;
    };
  });

  // Hand every render of the article to the session.
  $effect(() => {
    const current = session;
    const article = host;
    void renderTick;
    void editing;
    if (!current || !article || !article.isConnected) return;
    untrack(() => void current.mount(article));
  });

  // Reading time follows the source, debounced so typing stays cheap. A large
  // source is counted in time slices after the article has had its turn.
  $effect(() => {
    const text = source;
    let current = true;
    const timer = setTimeout(() => {
      void runStepsSliced(readingMetricsSteps(text), createPace(), () => current).then((metrics) => {
        if (metrics && current) reader.readMinutes = metrics.minutes;
      });
    }, text.length > 20_000 ? 300 : 0);
    return () => { current = false; clearTimeout(timer); };
  });

  // Find: paint the exact words (all hits, the active one emphasised) in the
  // rendered text. Runs in the effect flush so `reader.findTarget` is current
  // by the time the shell scrolls to the active match.
  $effect(() => {
    const article = host;
    void renderTick;
    const query = find.query;
    const caseSensitive = find.caseSensitive;
    const activeIndex = find.activeIndex;
    const total = find.matches.length;
    const hits = findMapIds;
    const activeIds = activeFindMapIds;
    if (!article || !article.isConnected || !visible || !find.show || !query) {
      clearFindHighlights();
      reader.findTarget = null;
      return;
    }
    untrack(() => {
      const hitBlocks = hits.map((id) => mappedElementById(article, id)).filter((element): element is HTMLElement => element !== null);
      const result = paintFindHighlights({
        host: article,
        query,
        caseSensitive,
        hitBlocks,
        activeIndex,
        totalMatches: total,
        activeBlock: activeIds[0] ? mappedElementById(article, activeIds[0]) : null,
      });
      reader.findTarget = result.target;
    });
    return () => {
      clearFindHighlights();
      reader.findTarget = null;
    };
  });

  // Persist the position when the window goes away.
  $effect(() => {
    const current = session;
    if (!current) return;
    const flush = () => current.flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  });

  function modalOpen(): boolean {
    return document.querySelector('dialog[open], .modal-backdrop, .context-menu, .palette') !== null;
  }

  function run(action: ReaderAction): boolean {
    switch (action) {
      case 'find': reader.handlers.find?.(); return true;
      case 'outline': reader.handlers.outline?.(); return true;
      case 'shortcuts': reader.shortcutsOpen = true; return true;
      default: return session?.perform(action) ?? false;
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    const result = readerKeyAction(event, {
      enabled: reader.keysEnabled,
      readerVisible: visible && session !== undefined,
      blocked: modalOpen(),
      editing,
      chordPending,
    });
    chordPending = result.chordPending;
    clearTimeout(chordTimer);
    if (chordPending) chordTimer = setTimeout(() => { chordPending = false; }, CHORD_TIMEOUT_MS);
    if (result.action && run(result.action)) event.preventDefault();
    else if (result.chordPending) event.preventDefault();
  }
</script>

<svelte:window onkeydown={handleKeydown} />
