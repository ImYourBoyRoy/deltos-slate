/**
 * Delegated visual (contenteditable) editing for mapped Markdown blocks.
 *
 * `mark()` is the only per-block work done when a render is committed: it
 * decides which mapped elements are visually editable and stamps their
 * attributes. Every event listener lives once on the article host and the
 * mutable per-block draft state (original text/HTML, draft Markdown, composition
 * flags) is created lazily the first time a block is actually touched, then
 * rebuilt from the then-current revision if the block survives a render that
 * changed the source map. Nothing here serializes a document: every edit is a
 * bounded source transaction reported through the context callbacks.
 */
import type { TextSelection, FormatAction } from './formatting';
import type { SourceMap } from './types';
import { canEditSimpleVisualBlock, EMPTY_VISUAL_MAP_ID, markdownForSimpleVisualBlock, type SimpleVisualBlockKind } from './visual-edit';
import { canEditRichVisualBlock, markdownForRichVisualBlock } from './rich-visual-edit';
import { canEditTableCell } from './table-edit';
import { applyVisibleTextTransaction, visibleTextChange } from './visual-text-transaction';
import { insertHardBreakAtSelection, insertPlainTextAtSelection } from './markdown-view-dom';
import { handleVisualEditingKeydown } from './markdown-view-visual-editing';
import type { VisualStructurePatch } from './visual-structure';

export const VISUAL_BLOCK_SELECTOR = '[data-map-kind="heading"], [data-map-kind="paragraph"], [data-map-kind="list_item"], [data-map-kind="task_item"], [data-map-kind="table_cell"]';
const EDITABLE_SELECTOR = '[data-visual-mode]';

type VisualMode = 'simple' | 'rich' | 'table' | 'empty';

/** What the slash menu (owned by the component) exposes to block editors. */
export interface VisualBlockSlashBridge {
  /** True while the menu is open for the block with this map id. */
  isActiveFor(mapId: string): boolean;
  /** True while the menu is attached to this exact element. */
  isTarget(element: HTMLElement): boolean;
  /** Map id of the block the menu is open for, if any. */
  targetMapId(): string | undefined;
  navigate(delta: 1 | -1): void;
  choose(): void;
  cancel(): void;
  open(element: HTMLElement, mapId: string, query: string, originalHtml: string): void;
  close(): void;
}

export interface VisualBlockCallbacks {
  onBlockEdit: (mapId: string, text: string, replacementMarkdown?: string) => boolean;
  onVisualDraftCommit: () => void;
  onVisualFormat: (mapId: string, selection: TextSelection, action: FormatAction) => boolean;
  onVisualStructureEdit: (patch: VisualStructurePatch) => boolean;
  onVisualPaste: (mapId: string, selection: TextSelection | null, html: string, plainText: string) => void;
  onVisualEditRejected: (message: string) => void;
}

export interface VisualBlockContext {
  host(): HTMLElement | undefined;
  /** The revision whose DOM and source map are currently committed. */
  revision(): { source: string; sourceMap: SourceMap };
  /** The live source prop (may be newer than the committed revision). */
  liveSource(): string;
  selectionFor(mapId: string): TextSelection | undefined;
  applyDraftEdit(
    mapId: string,
    selection: TextSelection,
    expectedMarkdown: string,
    replacementMarkdown: string,
    visualText?: string,
  ): TextSelection | null;
  /** Read at event time so replaced callback props are honoured. */
  callbacks(): VisualBlockCallbacks;
  slash: VisualBlockSlashBridge;
  setPendingVisualCaret(selection: TextSelection | null): void;
  sourceSelectionForPaste(element: HTMLElement, source: string, sourceMap: SourceMap): TextSelection | null;
}

interface BlockState {
  mapId: string;
  kind: string;
  mode: Exclude<VisualMode, 'empty'>;
  sourceHash: string;
  source: string;
  sourceMap: SourceMap;
  /** Selection of the block in the committed revision. */
  selection: TextSelection;
  /** Authored Markdown of the block in the committed revision. */
  markdown: string;
  initialHtml: string;
  originalText: string;
  originalHtml: string;
  draftSelection: TextSelection;
  draftMarkdown: string;
  taskCheckbox: HTMLInputElement | null;
  originalTaskChecked: boolean | undefined;
  composing: boolean;
  blurPending: boolean;
}

interface EmptyState {
  originalText: string;
  originalHtml: string;
  draftSelection: TextSelection;
  draftMarkdown: string;
  composing: boolean;
  blurPending: boolean;
}

const rejectedUnsupported = 'This visual edit used unsupported inline markup; edit the block in source instead';

function ariaLabelForKind(kind: string): string {
  return kind === 'heading' ? 'Editable Markdown heading'
    : kind === 'list_item' ? 'Editable Markdown list item'
      : kind === 'task_item' ? 'Editable Markdown task item'
        : kind === 'table_cell' ? 'Editable Markdown table cell'
          : 'Editable Markdown paragraph';
}

function taskLabel(checked: boolean): string {
  return checked ? 'Reopen Markdown task' : 'Complete Markdown task';
}

export interface VisualBlockController {
  /**
   * Stamp editable attributes on every eligible mapped block under `root`
   * (or `root` itself). Safe to run repeatedly; it never replaces content.
   */
  mark(root: ParentNode, sourceForRender: string): void;
  /** Append the single empty-document paragraph and make it editable. */
  markEmpty(sourceInsertionOffset?: number): void;
  /** Attach the delegated listeners to the host. Returns a detach function. */
  attach(host: HTMLElement): () => void;
  /** Drop draft state for blocks that no longer exist (host remount). */
  reset(): void;
}

export function createVisualBlockController(context: VisualBlockContext): VisualBlockController {
  let blockStates = new WeakMap<HTMLElement, BlockState>();
  let emptyStates = new WeakMap<HTMLElement, EmptyState>();

  const editableFor = (target: EventTarget | null): HTMLElement | null => {
    const element = target instanceof Element ? target.closest<HTMLElement>(EDITABLE_SELECTOR) : null;
    const host = context.host();
    return element && host?.contains(element) ? element : null;
  };

  /**
   * Draft state for a block, created on first use. `revalidate` is only set by
   * events that precede any DOM mutation (pointer, focus, keydown): an idle
   * block (never edited since its baseline, not dirty, not composing) is
   * rebuilt when a later render changed the source map, so offsets and the
   * (possibly remapped) map id are current. A block with an in-flight or
   * already-applied draft keeps its baseline, because its DOM and its draft
   * Markdown advance together.
   */
  function stateFor(element: HTMLElement, revalidate = false): BlockState | null {
    const mode = element.dataset.visualMode as VisualMode | undefined;
    if (!mode || mode === 'empty') return null;
    const mapId = element.dataset.mapId;
    const kind = element.dataset.mapKind;
    if (!mapId || !kind) return null;
    const { source, sourceMap } = context.revision();
    const existing = blockStates.get(element);
    if (existing) {
      if (!revalidate) return existing;
      if (existing.mapId === mapId && existing.sourceHash === sourceMap.sourceHash) return existing;
      const idle = existing.draftMarkdown === existing.markdown
        && !existing.composing
        && element.dataset.visualDirty !== 'true';
      if (!idle) return existing;
    }
    const selection = context.selectionFor(mapId);
    if (!selection) return existing ?? null;
    const markdown = source.slice(selection.from, selection.to);
    const taskCheckbox = kind === 'task_item'
      ? element.querySelector<HTMLInputElement>('input[type="checkbox"]')
      : null;
    const created: BlockState = {
      mapId,
      kind,
      mode: mode as BlockState['mode'],
      sourceHash: sourceMap.sourceHash,
      source,
      sourceMap,
      selection,
      markdown,
      initialHtml: element.innerHTML,
      originalText: element.textContent ?? '',
      originalHtml: element.innerHTML,
      draftSelection: selection,
      draftMarkdown: markdown,
      taskCheckbox,
      // A task change event can be the first thing a block sees; the committed
      // Markdown, not the already-toggled DOM, is the truthful baseline.
      originalTaskChecked: taskCheckbox ? /^\s*(?:[-+*]|\d+[.)])\s+\[[xX]\]/.test(markdown) : undefined,
      composing: false,
      blurPending: false,
    };
    if (taskCheckbox && document.activeElement === taskCheckbox) created.originalTaskChecked = taskCheckbox.checked;
    blockStates.set(element, created);
    return created;
  }

  const setComposition = (element: HTMLElement, state: { composing: boolean }, active: boolean) => {
    state.composing = active;
    element.dataset.visualComposing = active ? 'true' : 'false';
  };

  const revertDom = (element: HTMLElement, html: string) => {
    element.innerHTML = html;
    element.dataset.visualDirty = 'false';
  };

  function replacementFor(element: HTMLElement, state: BlockState): string | null {
    const { kind, mode } = state;
    const callbacks = context.callbacks();
    const text = element.textContent ?? '';
    const simpleEditable = mode === 'simple';
    const richEditable = mode === 'rich';
    const hasVisualHardBreak = kind === 'paragraph' && Boolean(element.querySelector('br'));
    const taskStateChanged = state.taskCheckbox !== null && state.taskCheckbox.checked !== state.originalTaskChecked;
    const visibleChange = visibleTextChange(state.originalText, text);

    // Normal rendered typing is a source transaction, not a DOM serialization.
    // The projection preserves the mapped block's Markdown wrappers,
    // destinations, list markers, heading markers, entities, and untouched
    // whitespace. The DOM remains a visual input surface only.
    if (!hasVisualHardBreak && !taskStateChanged && visibleChange) {
      const transaction = applyVisibleTextTransaction(state.draftMarkdown, kind, state.originalText, text);
      if (transaction) return transaction.nextBlockMarkdown;
    }

    // Hard breaks, checkbox state and backtick delimiter edits need the
    // bounded serializer; it never touches the article or neighbouring blocks.
    const useRichSerializer = richEditable && (hasVisualHardBreak
      || visibleChange?.insertedText.includes('`') === true
      // A rich-editable block may have no one-to-one visible-text projection
      // (literal underscores, escaped punctuation); the bounded rich
      // serializer is then the source-authoritative fallback.
      || !simpleEditable);
    if (useRichSerializer || hasVisualHardBreak) {
      const replacementMarkdown = markdownForRichVisualBlock(
        kind as 'heading' | 'paragraph' | 'list_item',
        state.draftMarkdown,
        element,
      );
      if (replacementMarkdown === null) {
        callbacks.onVisualEditRejected('This visual edit used unsupported inline markup; edit the block in source instead');
        return null;
      }
      return replacementMarkdown;
    }
    if (kind === 'task_item' || taskStateChanged) {
      return markdownForSimpleVisualBlock('task_item', state.draftMarkdown, text, undefined, state.taskCheckbox?.checked);
    }
    if (simpleEditable) {
      return markdownForSimpleVisualBlock(
        kind as SimpleVisualBlockKind,
        state.draftMarkdown,
        text,
        Number(element.dataset.mapLevel),
      );
    }
    if (!visibleChange || text === state.originalText) return state.draftMarkdown;
    callbacks.onVisualEditRejected('This visual edit could not be mapped exactly; edit the block in source instead');
    return null;
  }

  function applyDraft(element: HTMLElement, state: BlockState): boolean {
    if (state.kind === 'table_cell') return false;
    const text = element.textContent ?? '';
    const taskStateChanged = state.taskCheckbox !== null && state.taskCheckbox.checked !== state.originalTaskChecked;
    const hasVisualHardBreak = state.kind === 'paragraph' && Boolean(element.querySelector('br'));
    if (text === state.originalText && !taskStateChanged && !hasVisualHardBreak) {
      // Browser editing commands can mutate equivalent HTML without changing
      // visible Markdown text. Reject that instead of turning a formatting-only
      // DOM difference into a source rewrite.
      revertDom(element, state.originalHtml);
      return false;
    }
    const replacementMarkdown = replacementFor(element, state);
    if (replacementMarkdown === null) {
      revertDom(element, state.originalHtml);
      return false;
    }
    const nextSelection = context.applyDraftEdit(state.mapId, state.draftSelection, state.draftMarkdown, replacementMarkdown, text);
    if (!nextSelection) {
      revertDom(element, state.originalHtml);
      return false;
    }
    state.draftSelection = nextSelection;
    state.draftMarkdown = replacementMarkdown;
    state.originalText = element.textContent ?? '';
    state.originalHtml = element.innerHTML;
    state.originalTaskChecked = state.taskCheckbox?.checked;
    element.dataset.visualDirty = 'false';
    return true;
  }

  function commit(element: HTMLElement, state: BlockState) {
    if (state.composing) {
      state.blurPending = true;
      return;
    }
    const callbacks = context.callbacks();
    const text = element.textContent ?? '';
    const htmlChanged = element.innerHTML !== state.originalHtml;
    if (text !== state.originalText || htmlChanged) {
      if (state.kind === 'table_cell') {
        const applied = callbacks.onBlockEdit(state.mapId, text);
        if (!applied) {
          revertDom(element, state.originalHtml);
          return;
        }
        state.originalText = text;
        state.originalHtml = element.innerHTML;
        element.dataset.visualDirty = 'false';
        callbacks.onVisualDraftCommit();
        return;
      }
      if (!applyDraft(element, state)) return;
    } else {
      element.dataset.visualDirty = 'false';
    }
    if (state.draftMarkdown !== state.markdown) callbacks.onVisualDraftCommit();
  }

  function commitTaskCheckbox(element: HTMLElement, state: BlockState) {
    const checkbox = state.taskCheckbox;
    if (!checkbox) return;
    const callbacks = context.callbacks();
    const text = element.textContent ?? '';
    const replacementMarkdown = markdownForSimpleVisualBlock('task_item', state.draftMarkdown, text, undefined, checkbox.checked);
    const nextSelection = context.applyDraftEdit(state.mapId, state.draftSelection, state.draftMarkdown, replacementMarkdown, text);
    if (!nextSelection) {
      checkbox.checked = state.originalTaskChecked ?? false;
      checkbox.setAttribute('aria-label', taskLabel(checkbox.checked));
      return;
    }
    state.draftSelection = nextSelection;
    state.draftMarkdown = replacementMarkdown;
    state.originalText = text;
    state.originalHtml = element.innerHTML;
    state.originalTaskChecked = checkbox.checked;
    checkbox.setAttribute('aria-label', taskLabel(checkbox.checked));
    callbacks.onVisualDraftCommit();
  }

  // ---------------------------------------------------------------- empty block

  function emptyStateFor(element: HTMLElement): EmptyState | null {
    return emptyStates.get(element) ?? null;
  }

  function applyEmptyDraft(element: HTMLElement, state: EmptyState): boolean {
    const callbacks = context.callbacks();
    const text = element.textContent ?? '';
    const hasVisualHardBreak = Boolean(element.querySelector('br'));
    const replacementMarkdown = hasVisualHardBreak
      ? markdownForRichVisualBlock('paragraph', state.draftMarkdown, element)
      : text;
    if (replacementMarkdown === null) {
      revertDom(element, state.originalHtml);
      callbacks.onVisualEditRejected(rejectedUnsupported);
      return false;
    }
    const nextSelection = context.applyDraftEdit(EMPTY_VISUAL_MAP_ID, state.draftSelection, state.draftMarkdown, replacementMarkdown, text);
    if (!nextSelection) {
      revertDom(element, state.originalHtml);
      return false;
    }
    state.draftSelection = nextSelection;
    state.draftMarkdown = replacementMarkdown;
    state.originalText = text;
    state.originalHtml = element.innerHTML;
    element.dataset.visualDirty = 'false';
    return true;
  }

  function commitEmpty(element: HTMLElement, state: EmptyState) {
    if (state.composing) {
      state.blurPending = true;
      return;
    }
    const text = element.textContent ?? '';
    const hasVisualHardBreak = Boolean(element.querySelector('br'));
    if (text || hasVisualHardBreak) {
      if (!applyEmptyDraft(element, state)) return;
    } else element.dataset.visualDirty = 'false';
    if (state.draftMarkdown) context.callbacks().onVisualDraftCommit();
  }

  function isCaretAtEnd(element: HTMLElement): boolean {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !selection.isCollapsed || !element.contains(selection.anchorNode)) return false;
    try {
      const remaining = document.createRange();
      remaining.selectNodeContents(element);
      remaining.setStart(selection.anchorNode as Node, selection.anchorOffset);
      return remaining.toString().length === 0;
    } catch {
      return false;
    }
  }

  /** Slash-menu keyboard precedence shared by block and empty editors. */
  function handleSlashKeys(event: KeyboardEvent, mapId: string): boolean {
    const slash = context.slash;
    if (!slash.isActiveFor(mapId)) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      slash.navigate(event.key === 'ArrowDown' ? 1 : -1);
      return true;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      slash.choose();
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      slash.cancel();
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ delegated events

  const onPointerDown = (event: PointerEvent) => {
    const element = editableFor(event.target);
    if (!element || element.dataset.visualMode === 'empty') return;
    // A mapped-block click updates selection/ribbon state, but the browser can
    // leave focus on the document root after the rendered DOM was rebuilt.
    // Make the contenteditable the caret owner on pointer-down, and capture
    // the editing baseline now, before the first keystroke mutates the DOM.
    if (document.activeElement !== element) element.focus({ preventScroll: true });
    stateFor(element, true);
  };

  const onFocusIn = (event: FocusEvent) => {
    const element = editableFor(event.target);
    if (element) stateFor(element, true);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const element = editableFor(event.target);
    if (!element) return;
    if (element.dataset.visualMode === 'empty') {
      const state = emptyStateFor(element);
      if (!state) return;
      if (handleSlashKeys(event, EMPTY_VISUAL_MAP_ID)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (state.draftMarkdown) {
          const reverted = context.applyDraftEdit(EMPTY_VISUAL_MAP_ID, state.draftSelection, state.draftMarkdown, '', '');
          if (reverted) {
            state.draftSelection = reverted;
            state.draftMarkdown = '';
            context.callbacks().onVisualDraftCommit();
          }
        }
        element.textContent = '';
        state.originalText = '';
        state.originalHtml = '';
        element.blur();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        if (event.shiftKey) insertHardBreakAtSelection(element);
        else if (isCaretAtEnd(element)) element.blur();
      }
      return;
    }
    const state = stateFor(element, true);
    if (!state) return;
    if (handleSlashKeys(event, state.mapId)) return;
    const callbacks = context.callbacks();
    if (event.key === 'Escape') {
      event.preventDefault();
      if (state.draftMarkdown !== state.markdown) {
        const reverted = context.applyDraftEdit(state.mapId, state.draftSelection, state.draftMarkdown, state.markdown, element.textContent ?? '');
        if (reverted) {
          state.draftSelection = reverted;
          state.draftMarkdown = state.markdown;
          callbacks.onVisualDraftCommit();
        }
      }
      element.innerHTML = state.initialHtml;
      state.originalHtml = state.initialHtml;
      state.originalText = element.textContent ?? '';
      element.dataset.visualDirty = 'false';
      element.blur();
      return;
    }
    const host = context.host();
    if (!host) return;
    handleVisualEditingKeydown(event, {
      element,
      host,
      source: context.liveSource(),
      renderedSource: state.source,
      sourceMap: state.sourceMap,
      selection: state.draftSelection,
      renderedSelection: state.selection,
      mapId: state.mapId,
      kind: state.kind,
      simpleEditable: state.mode === 'simple',
      onVisualFormat: callbacks.onVisualFormat,
      onVisualStructureEdit: callbacks.onVisualStructureEdit,
      onVisualEditRejected: callbacks.onVisualEditRejected,
      setPendingVisualCaret: (nextSelection) => context.setPendingVisualCaret(nextSelection),
    });
  };

  const onCompositionStart = (event: CompositionEvent) => {
    const element = editableFor(event.target);
    if (!element) return;
    const state = element.dataset.visualMode === 'empty' ? emptyStateFor(element) : stateFor(element);
    if (state) setComposition(element, state, true);
  };

  const onCompositionEnd = (event: CompositionEvent) => {
    const element = editableFor(event.target);
    if (!element) return;
    if (element.dataset.visualMode === 'empty') {
      const state = emptyStateFor(element);
      if (!state) return;
      setComposition(element, state, false);
      if (state.blurPending) {
        state.blurPending = false;
        commitEmpty(element, state);
      } else if (element.dataset.visualDirty === 'true') applyEmptyDraft(element, state);
      return;
    }
    const state = stateFor(element);
    if (!state) return;
    setComposition(element, state, false);
    if (state.blurPending) {
      state.blurPending = false;
      commit(element, state);
    } else if (element.dataset.visualDirty === 'true') applyDraft(element, state);
  };

  const onPaste = (event: ClipboardEvent) => {
    const element = editableFor(event.target);
    if (!element) return;
    const callbacks = context.callbacks();
    const html = event.clipboardData?.getData('text/html') ?? '';
    const empty = element.dataset.visualMode === 'empty';
    const state = empty ? null : stateFor(element);
    if (!empty && !state) return;
    const kind = state?.kind;
    if (event.clipboardData?.types.includes('text/html') && html && kind !== 'table_cell') {
      event.preventDefault();
      event.stopPropagation();
      if (empty) {
        callbacks.onVisualPaste(EMPTY_VISUAL_MAP_ID, { from: 0, to: 0 }, html, event.clipboardData?.getData('text/plain') ?? '');
      } else if (state) {
        callbacks.onVisualPaste(
          state.mapId,
          context.sourceSelectionForPaste(element, state.source, state.sourceMap),
          html,
          event.clipboardData?.getData('text/plain') ?? '',
        );
      }
      return;
    }
    if (!event.clipboardData?.types.includes('text/plain')) {
      // Never allow rich clipboard HTML to become an unreviewed DOM mutation
      // inside a source-authoritative block editor.
      event.preventDefault();
      return;
    }
    event.preventDefault();
    insertPlainTextAtSelection(element, event.clipboardData.getData('text/plain'));
  };

  const onDrop = (event: DragEvent) => {
    // Asset-aware drop handling belongs to the Rust-owned path. Never let the
    // browser insert dropped HTML or local paths into a visual block.
    if (editableFor(event.target)) event.preventDefault();
  };

  /**
   * Browsers fire `beforeinput` ahead of every user-driven mutation (typing,
   * IME, paste, autocorrect, dictation), including when the block was focused
   * without this host seeing a `focusin`. Capturing the baseline here keeps it
   * pre-mutation, so the following `input` always diffs against the committed
   * text rather than against the already-edited DOM.
   */
  const onBeforeInput = (event: Event) => {
    const element = editableFor(event.target);
    if (element) stateFor(element, true);
  };

  const onInput = (event: Event) => {
    const element = editableFor(event.target);
    if (!element) return;
    const slash = context.slash;
    if (element.dataset.visualMode === 'empty') {
      const state = emptyStateFor(element);
      if (!state) return;
      element.dataset.visualDirty = 'true';
      const match = /^\/([a-z-]*)$/i.exec(element.textContent ?? '');
      if (match) {
        slash.open(element, EMPTY_VISUAL_MAP_ID, match[1] ?? '', '');
        return;
      }
      if (slash.targetMapId() === EMPTY_VISUAL_MAP_ID) slash.close();
      if (!state.composing) applyEmptyDraft(element, state);
      return;
    }
    if (event.target instanceof HTMLInputElement) return; // checkbox: handled by change
    const state = stateFor(element);
    if (!state) return;
    const currentText = element.textContent ?? '';
    element.dataset.visualDirty = currentText !== state.originalText || element.innerHTML !== state.originalHtml ? 'true' : 'false';
    // A slash command is active only while the block contains the command
    // token itself. This also works after the user selects an existing block's
    // text and replaces it with `/`, while preserving the original block for
    // Esc/cancel.
    const match = /^\/([a-z-]*)$/i.exec(currentText);
    if (match) {
      slash.open(element, state.mapId, match[1] ?? '', state.originalHtml);
      return;
    }
    if (slash.targetMapId() === state.mapId) slash.close();
    if (!state.composing && state.kind !== 'table_cell' && element.dataset.visualDirty === 'true') applyDraft(element, state);
  };

  const onBlur = (event: FocusEvent) => {
    const element = editableFor(event.target);
    // Only the editable element's own blur commits; focus leaving a child
    // (such as a task checkbox) inside the block does not.
    if (!element || event.target !== element) return;
    if (context.slash.isTarget(element)) context.slash.close();
    if (element.dataset.visualMode === 'empty') {
      const state = emptyStateFor(element);
      if (state) commitEmpty(element, state);
      return;
    }
    const state = stateFor(element);
    if (state) commit(element, state);
  };

  const onChange = (event: Event) => {
    const checkbox = event.target;
    if (!(checkbox instanceof HTMLInputElement) || checkbox.type !== 'checkbox') return;
    const element = editableFor(checkbox);
    if (!element) return;
    const state = stateFor(element);
    if (state?.taskCheckbox === checkbox) commitTaskCheckbox(element, state);
  };

  return {
    mark(root, sourceForRender) {
      const rootElement = root instanceof HTMLElement && root.matches(VISUAL_BLOCK_SELECTOR) ? [root] : [];
      const candidates = [...rootElement, ...root.querySelectorAll<HTMLElement>(VISUAL_BLOCK_SELECTOR)];
      for (const element of candidates) {
        const mapId = element.dataset.mapId;
        const kind = element.dataset.mapKind;
        if (!mapId || !kind) continue;
        const selection = context.selectionFor(mapId);
        if (!selection) continue;
        const markdown = sourceForRender.slice(selection.from, selection.to);
        if (kind === 'list_item' && element.querySelector('[data-map-kind]')) continue;
        // Nested lists remain source-assisted because their indentation and
        // continuation blocks are structural. Inline images are different: the
        // rich serializer preserves their Markdown source.
        if (element.querySelector('ul, ol')) continue;
        const simpleEditable = kind !== 'table_cell' && canEditSimpleVisualBlock(kind, markdown);
        const richEditable = kind !== 'table_cell' && !simpleEditable
          && canEditRichVisualBlock(kind, markdown, element);
        if (kind === 'table_cell') {
          if (!canEditTableCell(markdown, element.textContent ?? '')) continue;
        } else if (!simpleEditable && !richEditable) continue;
        element.contentEditable = 'true';
        element.tabIndex = -1;
        element.setAttribute('role', 'textbox');
        element.setAttribute('aria-multiline', kind === 'paragraph' || kind === 'list_item' || kind === 'task_item' || kind === 'table_cell' ? 'true' : 'false');
        element.setAttribute('aria-label', ariaLabelForKind(kind));
        element.title = 'Click to edit this Markdown block';
        element.dataset.visualEditable = 'true';
        element.dataset.visualMode = kind === 'table_cell' ? 'table' : simpleEditable ? 'simple' : 'rich';
        if (kind === 'task_item') {
          const checkbox = element.querySelector<HTMLInputElement>('input[type="checkbox"]');
          if (checkbox) {
            // Comrak renders task controls disabled because the rendered pane
            // is normally read-only. In visual-edit mode the checkbox is a
            // bounded source edit; the change handler patches the mapped task
            // item and rolls back on error.
            checkbox.disabled = false;
            checkbox.setAttribute('aria-label', taskLabel(checkbox.checked));
          }
        }
      }
    },

    markEmpty(sourceInsertionOffset = 0) {
      const host = context.host();
      if (!host) return;
      const element = document.createElement('p');
      element.className = 'visual-empty-block';
      element.dataset.mapId = EMPTY_VISUAL_MAP_ID;
      element.dataset.mapKind = 'paragraph';
      element.dataset.visualEditable = 'true';
      element.dataset.visualMode = 'empty';
      element.contentEditable = 'true';
      element.setAttribute('role', 'textbox');
      element.setAttribute('aria-multiline', 'true');
      element.setAttribute('aria-label', 'Editable empty Markdown document');
      element.title = 'Start writing Markdown';
      host.append(element);
      emptyStates.set(element, {
        originalText: '',
        originalHtml: '',
        draftSelection: { from: sourceInsertionOffset, to: sourceInsertionOffset },
        draftMarkdown: '',
        composing: false,
        blurPending: false,
      });
    },

    attach(host) {
      host.addEventListener('pointerdown', onPointerDown);
      host.addEventListener('focusin', onFocusIn);
      host.addEventListener('keydown', onKeyDown);
      host.addEventListener('compositionstart', onCompositionStart);
      host.addEventListener('compositionend', onCompositionEnd);
      host.addEventListener('paste', onPaste);
      host.addEventListener('drop', onDrop);
      host.addEventListener('beforeinput', onBeforeInput);
      host.addEventListener('input', onInput);
      host.addEventListener('change', onChange);
      // `blur` does not bubble; the capture phase sees it for every descendant.
      host.addEventListener('blur', onBlur, true);
      return () => {
        host.removeEventListener('pointerdown', onPointerDown);
        host.removeEventListener('focusin', onFocusIn);
        host.removeEventListener('keydown', onKeyDown);
        host.removeEventListener('compositionstart', onCompositionStart);
        host.removeEventListener('compositionend', onCompositionEnd);
        host.removeEventListener('paste', onPaste);
        host.removeEventListener('drop', onDrop);
        host.removeEventListener('beforeinput', onBeforeInput);
        host.removeEventListener('input', onInput);
        host.removeEventListener('change', onChange);
        host.removeEventListener('blur', onBlur, true);
      };
    },

    reset() {
      blockStates = new WeakMap();
      emptyStates = new WeakMap();
    },
  };
}
