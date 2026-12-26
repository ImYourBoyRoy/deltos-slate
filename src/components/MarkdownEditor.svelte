<script lang="ts" module>
  /** Caret requests already carried out, so a later editor or edit does not repeat one. */
  const placed = new WeakSet<object>();
</script>

<script lang="ts">
  import { mount, onDestroy, onMount, unmount, untrack } from 'svelte';
  import LiveFragment, { type LiveFragmentContext } from './LiveFragment.svelte';
  import { registerSourceViewport } from '../lib/source-viewport';
  import { pageCspNonce } from '../lib/csp-nonce';
  import { isAndroidWebview } from '../lib/android-chrome';
  import { pressActionFor } from '../lib/long-press';
  import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
    import type { ViewUpdate } from '@codemirror/view';
  import type { Decoration as CodeMirrorDecoration } from '@codemirror/view';
  import { sourceCompletionContext } from '../lib/source-completions';
  import { spellcheckContentAttributes } from '../lib/spellcheck';
  import type { SlashCommand } from '../lib/slash';
  import type { FormatAction } from '../lib/formatting';
  import { contextMenuSelectionForPosition, sourceContextTargetAtPosition } from '../lib/source-context';
  import {
    editorInsertToSource,
    editorOffsetToSourceOffset,
    editorSelectionToSourceSelection,
    sourceInsertToEditor,
    sourceOffsetToEditorOffset,
    sourceSelectionToEditorSelection,
  } from '../lib/line-ending-coords';
  import { applySourceDocumentChanges, sourceDocumentChange, type SourceDocumentChange } from '../lib/source-sync';
  import type { MarkdownProfile, SourceMap } from '../lib/types';

  type TextRange = { from: number; to: number };

  interface Props {
    source?: string;
    lineEnding?: string;
    profile?: MarkdownProfile;
    headingSlugs?: string[];
    completionPaths?: string[];
    spellcheckEnabled?: boolean;
    spellcheckLocale?: string;
    sourceMap?: SourceMap;
    onChange?: (changes: SourceDocumentChange[]) => void;
    onSelection?: (from: number, to: number) => void;
    onPaste?: (event: ClipboardEvent) => void;
    autofocus?: boolean;
    /** Phone Raw view: show and select the source without a caret, keyboard or edits. */
    readOnly?: boolean;
    /** The writing page: the same Markdown, shown as the finished page while it is typed. */
    live?: boolean;
    fragments?: LiveFragmentContext | undefined;
    /** Put the caret (or selection) here after an edit made outside the editor, such as the formatting bar. */
    caretRequest?: TextRange | null;
    findMatches?: TextRange[];
    activeFindMatch?: TextRange | null;
    hoveredSourceSelection?: TextRange | null;
    externalSourceSelection?: TextRange | null;
    /**
     * The other Split pane's selection (authored source offsets), painted in the mirror colour. Never
     * moves the caret, takes focus or edits; `null` clears it.
     */
    mirrorSelection?: TextRange | null;
    onHover?: (from: number | null, to: number | null) => void;
    onContextMenu?: (from: number, to: number, clientX: number, clientY: number) => void;
    onOpenLink?: (target: string) => void;
    onSourceSlashCommand?: (command: SlashCommand, selection: TextRange) => void;
    onFormat?: (action: FormatAction) => void;
    /** The editor is on screen: a caller can restore the reading place now. */
    onReady?: () => void;
  }

  let {
    source = '',
    lineEnding = 'LF',
    profile = 'github',
    headingSlugs = [],
    completionPaths = [],
    spellcheckEnabled = true,
    spellcheckLocale = 'en-US',
    sourceMap = { version: 1, sourceHash: '', spans: [] },
    onChange = () => undefined,
    onSelection = () => undefined,
    onPaste = () => undefined,
    autofocus = true,
    readOnly = false,
    live = false,
    fragments = undefined,
    caretRequest = null,
    findMatches = [],
    activeFindMatch = null,
    hoveredSourceSelection = null,
    externalSourceSelection = null,
    mirrorSelection = null,
    onHover = () => undefined,
    onContextMenu = () => undefined,
    onOpenLink = () => undefined,
    onSourceSlashCommand = () => undefined,
    onReady = () => undefined,
    onFormat = () => undefined,
  }: Props = $props();

  let host = $state<HTMLDivElement>();
  // Raw state: the EditorView and the closures below are written once from the
  // async mount and must wake the effects that wait on them, but must never be
  // deep-proxied.
  let view = $state.raw<import('@codemirror/view').EditorView | undefined>();
  let destroyed = false;
  let applyingExternalSource = false;
  let applyingExternalSelection = false;
  // Authored-source mirror of the CodeMirror document. Deliberately not
  // reactive: it changes on every keystroke and the effects below only need
  // to read its current value.
  let editorSource = untrack(() => source);
  let applyFindHighlights = $state.raw<((matches: TextRange[], active: TextRange | null, hover: TextRange | null, mirror: TextRange | null) => void) | undefined>();
  let lastScrolledFindMatch = '';
  let lastFindHighlightsKey = '';
  let scrollSelectionIntoView: ((from: number, to: number) => void) | undefined;
  let pendingHoverPoint: { x: number; y: number } | null | undefined;
  let hoverSchedule: (() => void) | undefined;
  let applyEditorSpellcheck = $state.raw<((enabled: boolean, locale: string) => void) | undefined>();
  let lastReadOnly = false;
  let unregisterViewport: (() => void) | undefined;
  let applyEditable = $state.raw<((readOnly: boolean) => void) | undefined>();
  let editorSpellcheckKey = '';
  let editorHasFocus = false;
  let removeEditorFocusListeners: (() => void) | undefined;

  function flushScheduledHover() {
    hoverSchedule?.();
    hoverSchedule = undefined;
    pendingHoverPoint = undefined;
  }

  function scheduleHover(point: { x: number; y: number } | null) {
    pendingHoverPoint = point;
    if (hoverSchedule !== undefined) return;
    const flush = () => {
      hoverSchedule = undefined;
      const nextPoint = pendingHoverPoint;
      pendingHoverPoint = undefined;
      if (!nextPoint || !view) {
        onHover(null, null);
        return;
      }
      const nextPosition = view.posAtCoords(nextPoint);
      if (nextPosition === null || nextPosition === undefined) onHover(null, null);
      else {
        const authored = editorOffsetToSourceOffset(editorSource, nextPosition, lineEnding);
        onHover(authored, authored);
      }
    };
    if (typeof window.requestAnimationFrame === 'function') {
      const frame = window.requestAnimationFrame(flush);
      hoverSchedule = () => window.cancelAnimationFrame(frame);
    } else {
      const timer = window.setTimeout(flush, 0);
      hoverSchedule = () => window.clearTimeout(timer);
    }
  }

  onMount(async () => {
    const [{ EditorState, Compartment, Prec, StateEffect, StateField, RangeSetBuilder }, { EditorView, Decoration, keymap, lineNumbers, highlightActiveLine, drawSelection, placeholder }, { defaultKeymap, history, indentWithTab }, { markdown, markdownLanguage }, { syntaxHighlighting, HighlightStyle }, { acceptCompletion, autocompletion, completionStatus }, { tags }, { languages }, { emojiCompletion }] = await Promise.all([
      import('@codemirror/state'),
      import('@codemirror/view'),
      import('@codemirror/commands'),
      import('@codemirror/lang-markdown'),
      import('@codemirror/language'),
      import('@codemirror/autocomplete'),
      // Only the highlight style needs the tag table; keep it out of the
      // eagerly loaded application chunk with the rest of CodeMirror.
      import('@lezer/highlight'),
      // Only the list of grammars; each grammar loads when a fence needs it.
      import('@codemirror/language-data'),
      import('../lib/emoji-completion'),
    ]);
    // `live` is fixed for the life of one editor: the surface mounts a new one to switch.
    const isLive = untrack(() => live);
    const liveModules = isLive ? await Promise.all([import('../lib/live-preview'), import('../lib/live-keys'), import('../lib/live-suggest')]) : null;
    if (destroyed) return;

    const markdownHighlightStyle = HighlightStyle.define([
      { tag: tags.link, color: 'var(--editor-link)', textDecoration: 'underline' },
      { tag: tags.url, color: 'var(--editor-url)' },
      { tag: tags.heading, color: 'var(--editor-heading)', fontWeight: '700' },
      { tag: tags.emphasis, fontStyle: 'italic' },
      { tag: tags.strong, fontWeight: '700' },
      { tag: tags.strikethrough, textDecoration: 'line-through' },
      { tag: tags.keyword, color: 'var(--editor-keyword)' },
      { tag: [tags.atom, tags.bool, tags.literal], color: 'var(--editor-literal)' },
      { tag: [tags.string, tags.deleted], color: 'var(--editor-string)' },
      { tag: [tags.regexp, tags.escape, tags.special(tags.string)], color: 'var(--editor-escape)' },
      { tag: [tags.typeName, tags.namespace, tags.className], color: 'var(--editor-type)' },
      { tag: [tags.propertyName, tags.variableName], color: 'var(--editor-property)' },
      { tag: [tags.meta, tags.comment], color: 'var(--editor-meta)' },
      { tag: tags.invalid, color: 'var(--danger)' },
    ]);

    const setFindHighlights = StateEffect.define<{ from: number; to: number; className: string }[]>();
    const findHighlightField = StateField.define({
      create: () => Decoration.none,
      update(decorations, transaction) {
        let next = decorations.map(transaction.changes);
        for (const effect of transaction.effects) {
          if (!effect.is(setFindHighlights)) continue;
          const builder = new RangeSetBuilder<CodeMirrorDecoration>();
          const ranges = effect.value
            .filter((range) => range.from >= 0 && range.from < range.to && range.to <= transaction.state.doc.length)
            .sort((left, right) => left.from - right.from || left.to - right.to);
          for (const range of ranges) {
            builder.add(range.from, range.to, Decoration.mark({ class: range.className }));
          }
          next = builder.finish();
        }
        return next;
      },
      provide: (field) => EditorView.decorations.from(field),
    });

    const spellcheckCompartment = new Compartment();
    const editableCompartment = new Compartment();
    const editableExtensions = (ro: boolean) => [EditorView.editable.of(!ro), EditorState.readOnly.of(ro)];
    const sourceCompletion = (context: CompletionContext): CompletionResult | null => {
      const sourcePosition = editorOffsetToSourceOffset(editorSource, context.pos, lineEnding);
      const completion = sourceCompletionContext(editorSource, sourcePosition, profile, headingSlugs, context.explicit, completionPaths);
      if (!completion) return null;
      return {
        from: sourceOffsetToEditorOffset(editorSource, completion.from, lineEnding),
        options: completion.options.map((option) => ({
          label: option.label,
          ...(option.slashCommand ? { displayLabel: option.label.replace(/^\//u, '') } : {}),
          detail: option.detail,
          type: option.type,
          apply: option.slashCommand
            ? (_view: import('@codemirror/view').EditorView) => {
              // Keep the slash outside CodeMirror's query replacement range,
              // but pass the complete authored command to the application
              // transaction when the option is selected.
              const authored = { from: Math.max(0, completion.from - 1), to: completion.to };
              onSourceSlashCommand(option.slashCommand!, authored);
            }
            : option.applyText !== undefined
              ? (view: import('@codemirror/view').EditorView, _completion: Completion, from: number, to: number) => {
                const insert = option.applyText!;
                const cursor = from + (option.cursorOffset ?? insert.length);
                view.dispatch({ changes: { from, to, insert }, selection: { anchor: cursor } });
              }
            : option.applyText ?? option.label,
        })),
        // Slash commands are also found by other words ("/todo"), so their order is kept as it comes.
        ...(completion.kind === 'slash' ? { filter: false } : { validFor: completion.validFor }),
      };
    };

    // Enter right after typing "/table": the menu may still be catching up, because a phone keyboard
    // corrects the word at that very moment. The best match is taken anyway.
    const takeSlashCommand = (view: import('@codemirror/view').EditorView): boolean => {
      if (completionStatus(view.state) === null) return false;
      if (acceptCompletion(view)) return true;
      const at = view.state.selection.main.head;
      const typed = /\/([\p{L}\p{N}-]{2,})$/u.exec(view.state.doc.lineAt(at).text.slice(0, at - view.state.doc.lineAt(at).from))?.[1]?.toLowerCase();
      const to = editorOffsetToSourceOffset(editorSource, at, lineEnding);
      const completion = typed ? sourceCompletionContext(editorSource, to, profile, headingSlugs, false, completionPaths) : null;
      const match = completion?.options.find((option) => option.slashCommand);
      if (!completion || !match?.slashCommand) return false;
      onSourceSlashCommand(match.slashCommand, { from: Math.max(0, completion.from - 1), to: completion.to });
      return true;
    };

    // Only a plain LF file needs a fixed separator (a stray CR stays a character there). With "\r\n" fixed,
    // CodeMirror would not see the "\n" of an inserted text as a line break, so Enter would misbehave.
    const separator = lineEnding === 'CRLF' || (lineEnding === 'CR' && !source.includes('\n')) ? [] : EditorState.lineSeparator.of(lineEnding === 'CR' ? '\r' : '\n');
    const state = EditorState.create({
      doc: source,
      extensions: [
        separator,
        ...(liveModules ? [
          liveModules[0].livePreview({
            mathEnabled: () => profile !== 'commonmarkStrict',
            format: (action) => onFormat(action),
            mountFragment: (target, text, onRendered) => {
              const component = mount(LiveFragment, { target, props: { initial: text, context: untrack(() => fragments)!, onRendered } });
              return { setMarkdown: (next) => component.setMarkdown(next), destroy: () => void unmount(component) };
            },
          }),
          Prec.highest(keymap.of([{ key: 'Enter', run: takeSlashCommand }])),
          Prec.highest(keymap.of(liveModules[1].liveKeymap as import('@codemirror/view').KeyBinding[])),
          liveModules[2].liveSuggest(!matchMedia('(pointer: coarse)').matches),
          placeholder('Start writing…'),
          EditorView.editorAttributes.of({ class: 'cm-live' }),
        ] : [lineNumbers(), highlightActiveLine(), drawSelection()]),
        history(),
        markdown({ codeLanguages: languages, ...(isLive ? { base: markdownLanguage } : {}) }),
        syntaxHighlighting(markdownHighlightStyle, { fallback: true }),
        EditorView.lineWrapping,
        // Packaged builds carry a style nonce, so CodeMirror's injected <style> needs it (see csp-nonce.ts).
        EditorView.cspNonce.of(pageCspNonce()),
        editableCompartment.of(editableExtensions(untrack(() => readOnly))),
        EditorView.contentAttributes.of({ 'aria-label': isLive ? 'Document text' : 'Markdown source' }),
        // The source pane is often mounted beside the rendered editor. Keep
        // the browser dictionary off until CodeMirror actually owns focus so
        // large source updates do not trigger a second full-text scan while a
        // user is typing in the rendered surface.
        spellcheckCompartment.of(EditorView.contentAttributes.of(spellcheckContentAttributes(false, spellcheckLocale))),
        // Undo/redo is owned by the application so source edits and visual
        // range patches share one history and render lifecycle.
        Prec.high(keymap.of((['bold', 'italic', 'underline'] as const).map((action) => ({ key: `Mod-${action[0]}`, run: () => { onFormat(action); return true; } })))),
        keymap.of([...defaultKeymap, indentWithTab]),
        autocompletion({ override: [sourceCompletion, emojiCompletion], activateOnTyping: true, icons: false, maxRenderedOptions: 40 }),
        findHighlightField,
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (update.docChanged) {
            // CodeMirror keeps LF internally, also for a CRLF document. Map
            // every change back into authored source coordinates before the
            // rest of the app touches active.source / source maps.
            const changes: SourceDocumentChange[] = [];
            update.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
              changes.push({
                from: editorOffsetToSourceOffset(editorSource, from, lineEnding),
                to: editorOffsetToSourceOffset(editorSource, to, lineEnding),
                insert: editorInsertToSource(inserted.toString(), lineEnding),
              });
            });
            const nextSource = applySourceDocumentChanges(editorSource, changes);
            // This fallback is only for an unexpected cache mismatch. Normal
            // typing applies the change ranges without serializing the complete
            // CodeMirror document a second time.
            editorSource = nextSource
              ?? editorInsertToSource(update.state.doc.toString(), lineEnding);
            if (!applyingExternalSource) onChange(changes);
          }
          if ((update.selectionSet || update.docChanged) && !applyingExternalSelection && !applyingExternalSource) {
            const range = update.state.selection.main;
            const authored = editorSelectionToSourceSelection(
              editorSource,
              { from: range.from, to: range.to },
              lineEnding,
            );
            onSelection(authored.from, authored.to);
          }
        }),
      ],
    });
    if (!host) return;
    const editorHost = host;
    view = new EditorView({ state, parent: editorHost });
    applyEditorSpellcheck = (enabled, locale) => {
      view?.dispatch({
        effects: spellcheckCompartment.reconfigure(
          EditorView.contentAttributes.of(spellcheckContentAttributes(enabled && editorHasFocus, locale)),
        ),
      });
    };
    lastReadOnly = untrack(() => readOnly);
    unregisterViewport = registerSourceViewport({
      topOffset: () => {
        if (!view) return null;
        const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop - view.documentPadding.top);
        return editorOffsetToSourceOffset(editorSource, block.from, lineEnding);
      },
      reveal: (offset) => {
        if (!view) return;
        const position = sourceOffsetToEditorOffset(editorSource, offset, lineEnding);
        view.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'start', yMargin: 0 }) });
      },
      scroller: () => view?.scrollDOM ?? null,
      topPosition: () => {
        if (!view) return null;
        const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop - view.documentPadding.top);
        const from = editorOffsetToSourceOffset(editorSource, block.from, lineEnding);
        const to = editorOffsetToSourceOffset(editorSource, block.to, lineEnding);
        const fraction = block.height > 0
          ? Math.min(1, Math.max(0, (view.scrollDOM.scrollTop - view.documentPadding.top - block.top) / block.height))
          : 0;
        return from + fraction * (to - from);
      },
      scrollToPosition: (offset) => {
        if (!view) return null;
        const whole = Math.floor(offset);
        const position = sourceOffsetToEditorOffset(editorSource, whole, lineEnding);
        const block = view.lineBlockAt(Math.min(position, view.state.doc.length));
        const span = Math.max(1, block.to - block.from);
        const fraction = Math.min(1, Math.max(0, (position + (offset - whole) - block.from) / span));
        view.scrollDOM.scrollTop = Math.max(0, block.top + view.documentPadding.top + fraction * block.height);
        return view.scrollDOM.scrollTop;
      },
      rangeVisible: (from, to, margin) => {
        if (!view) return false;
        const top = view.coordsAtPos(sourceOffsetToEditorOffset(editorSource, from, lineEnding));
        const bottom = view.coordsAtPos(sourceOffsetToEditorOffset(editorSource, to, lineEnding));
        if (!top || !bottom) return false;
        const frame = view.scrollDOM.getBoundingClientRect();
        return top.top >= frame.top + margin && bottom.bottom <= frame.bottom - margin;
      },
    });
    applyEditable = (ro) => view?.dispatch({ effects: editableCompartment.reconfigure(editableExtensions(ro)) });
    editorSpellcheckKey = `${spellcheckEnabled}:${spellcheckLocale}`;
    const handleEditorFocusIn = () => {
      if (editorHasFocus) return;
      editorHasFocus = true;
      applyEditorSpellcheck?.(spellcheckEnabled, spellcheckLocale);
    };
    const handleEditorFocusOut = () => {
      if (!editorHasFocus) return;
      editorHasFocus = false;
      applyEditorSpellcheck?.(spellcheckEnabled, spellcheckLocale);
    };
    editorHost.addEventListener('focusin', handleEditorFocusIn);
    editorHost.addEventListener('focusout', handleEditorFocusOut);
    removeEditorFocusListeners = () => {
      editorHost.removeEventListener('focusin', handleEditorFocusIn);
      editorHost.removeEventListener('focusout', handleEditorFocusOut);
      removeEditorFocusListeners = undefined;
    };
    scrollSelectionIntoView = (from, to) => {
      if (!view) return;
      // A selection already on screen stays where it is: moving it would shift the pane under the
      // reader (and, with linked scrolling, drag the other pane along).
      try {
        const top = view.coordsAtPos(from);
        const bottom = view.coordsAtPos(Math.min(to, view.state.doc.length));
        const frame = view.scrollDOM.getBoundingClientRect();
        if (top && bottom && top.top >= frame.top + 24 && bottom.bottom <= frame.bottom - 24) return;
      } catch {
        // Not measurable right now (detached or layout-less host): fall through and scroll to it.
      }
      view.dispatch({
        effects: EditorView.scrollIntoView(from, { y: 'center', yMargin: 72 }),
      });
    };
    editorHost.addEventListener('click', handleModifiedLinkClick);
    editorSource = untrack(() => source);
    applyFindHighlights = (matches, active, hover, mirror) => {
      const activeKey = active ? `${active.from}:${active.to}` : '';
      const hoverKey = hover ? `${hover.from}:${hover.to}` : '';
      const mirrorKey = mirror ? `${mirror.from}:${mirror.to}` : '';
      const highlightsKey = `${matches.map((match) => `${match.from}:${match.to}`).join(',')}|${activeKey}|${hoverKey}|${mirrorKey}`;
      if (highlightsKey === lastFindHighlightsKey) return;
      lastFindHighlightsKey = highlightsKey;
      // The CodeMirror selection layer stays out of the way while a mirror is shown: the mirror is
      // the other pane's selection, painted in its own colour, not a selection made here.
      view?.dom.classList.toggle('cm-has-mirror', Boolean(mirror));
      view?.dispatch({
        effects: setFindHighlights.of(matches.map((match) => ({
          ...match,
          className: `${match.from}:${match.to}` === activeKey ? 'cm-find-match-active' : 'cm-find-match',
        })).concat(hover && !matches.some((match) => match.from === hover.from && match.to === hover.to)
          ? [{ ...hover, className: 'cm-map-hover' }]
          : []).concat(mirror ? [{ ...mirror, className: 'cm-mirror-selection' }] : [])),
      });
    };
    if (untrack(() => autofocus) && !untrack(() => readOnly)) view.focus();
    onReady();
  });

  $effect(() => {
    const apply = applyEditable;
    const next = readOnly;
    if (!view || !apply) return;
    untrack(() => {
      const wasReadOnly = lastReadOnly;
      lastReadOnly = next;
      if (wasReadOnly === next) return;
      apply(next);
      // Leaving the read-only phone Raw view (the pencil) hands the caret to the editor.
      if (wasReadOnly && autofocus) view?.focus();
    });
  });

  $effect(() => {
    const apply = applyEditorSpellcheck;
    if (!view || !apply) return;
    const nextKey = `${spellcheckEnabled}:${spellcheckLocale}`;
    if (nextKey === editorSpellcheckKey) return;
    editorSpellcheckKey = nextKey;
    untrack(() => apply(spellcheckEnabled, spellcheckLocale));
  });

  $effect(() => {
    const currentView = view;
    const nextSource = source;
    const separatorMode = lineEnding;
    if (!currentView || nextSource === editorSource) return;
    untrack(() => {
      const change = sourceDocumentChange(editorSource, nextSource);
      applyingExternalSource = true;
      try {
        if (change) {
          currentView.dispatch({
            changes: {
              from: sourceOffsetToEditorOffset(editorSource, change.from, separatorMode),
              to: sourceOffsetToEditorOffset(editorSource, change.to, separatorMode),
              insert: sourceInsertToEditor(change.insert, separatorMode),
            },
          });
        }
      } finally {
        editorSource = nextSource;
        applyingExternalSource = false;
      }
    });
  });

  $effect(() => {
    const currentView = view;
    const applyHighlights = applyFindHighlights;
    const matches = findMatches;
    const activeMatch = activeFindMatch;
    const hover = hoveredSourceSelection;
    const mirror = mirrorSelection;
    const separatorMode = lineEnding;
    if (!currentView || !applyHighlights) return;
    untrack(() => {
      // Each conversion is a binary search against a per-source CR index, so a
      // large find result list no longer costs O(matches x document length).
      const toEditor = (range: TextRange) => sourceSelectionToEditorSelection(editorSource, range, separatorMode);
      const editorFindMatches = matches.map(toEditor);
      const editorActiveFind = activeMatch ? toEditor(activeMatch) : null;
      const editorHover = hover ? toEditor(hover) : null;
      const editorMirror = mirror && mirror.from < mirror.to ? toEditor(mirror) : null;
      applyHighlights(editorFindMatches, editorActiveFind, editorHover, editorMirror);
      const key = editorActiveFind ? `${editorActiveFind.from}:${editorActiveFind.to}` : '';
      if (editorActiveFind && key !== lastScrolledFindMatch && editorActiveFind.to <= currentView.state.doc.length) {
        lastScrolledFindMatch = key;
        currentView.dispatch({
          selection: { anchor: editorActiveFind.from, head: editorActiveFind.to },
          scrollIntoView: true,
        });
      }
    });
  });

  $effect(() => {
    const currentView = view;
    const external = externalSourceSelection;
    const separatorMode = lineEnding;
    if (!currentView || !external) return;
    untrack(() => {
      const editorSelectionRange = sourceSelectionToEditorSelection(editorSource, external, separatorMode);
      const selectionKey = `${editorSelectionRange.from}:${editorSelectionRange.to}`;
      const current = currentView.state.selection.main;
      if (`${current.from}:${current.to}` !== selectionKey
        && editorSelectionRange.from >= 0
        && editorSelectionRange.to <= currentView.state.doc.length) {
        applyingExternalSelection = true;
        try {
          currentView.dispatch({
            selection: { anchor: editorSelectionRange.from, head: editorSelectionRange.to },
          });
          scrollSelectionIntoView?.(editorSelectionRange.from, editorSelectionRange.to);
        } finally {
          applyingExternalSelection = false;
        }
      }
    });
  });

  $effect(() => {
    const currentView = view;
    const request = caretRequest;
    const separatorMode = lineEnding;
    if (!currentView || !request || placed.has(request)) return;
    placed.add(request);
    untrack(() => {
      const range = sourceSelectionToEditorSelection(editorSource, request, separatorMode);
      if (range.to > currentView.state.doc.length) return;
      if (live) {
        void import('../lib/live-preview').then(({ enterLiveTable, focusedLiveTable }) => {
          if (focusedLiveTable()?.restoreSelection(range.from, range.to)) return;
          place();
          // A new table is ready to type in.
          if (currentView && currentView === view) enterLiveTable(currentView, range.from, range.to);
        });
      } else place();
      function place() {
        if (!currentView || currentView !== view || range.to > currentView.state.doc.length) return;
        currentView.focus();
        currentView.dispatch({ selection: { anchor: range.from, head: range.to }, scrollIntoView: true });
      }
    });
  });

  onDestroy(() => {
    destroyed = true;
    flushScheduledHover();
    host?.removeEventListener('click', handleModifiedLinkClick);
    removeEditorFocusListeners?.();
    removeEditorFocusListeners = undefined;
    applyEditorSpellcheck = undefined;
    unregisterViewport?.();
    view?.destroy();
  });

  function handleModifiedLinkClick(event: MouseEvent) {
    if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || !view) return;
    const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (position === null || position === undefined) return;
    const sourcePosition = editorOffsetToSourceOffset(editorSource, position, lineEnding);
    const target = sourceContextTargetAtPosition(
      editorSource,
      sourceMap,
      sourcePosition,
      sourcePosition,
    );
    if (!target || target.kind !== 'link') return;
    event.preventDefault();
    event.stopPropagation();
    onOpenLink(target.target);
  }
</script>

<div class="editor-host" class:live-host={live} bind:this={host} role="region" aria-label={live ? 'Document editor' : 'Markdown source editor'} oncontextmenu={(event) => {
  if (pressActionFor(event, isAndroidWebview()) === 'system') { event.stopPropagation(); return; }
  event.preventDefault();
  event.stopPropagation();
  const position = view?.posAtCoords({ x: event.clientX, y: event.clientY });
  if (position !== null && position !== undefined && view) {
    const selected = view.state.selection.main;
    const contextRange = contextMenuSelectionForPosition(position, selected);
    const authored = editorSelectionToSourceSelection(editorSource, contextRange, lineEnding);
    onContextMenu(authored.from, authored.to, event.clientX, event.clientY);
  }
}} onpointermove={(event) => {
  if (!view) return;
  scheduleHover({ x: event.clientX, y: event.clientY });
}} onpointerleave={() => scheduleHover(null)} onpastecapture={(event) => {
  // Before CodeMirror sees it, which would take the plain text and leave formatting and pictures behind.
  if (!(event.target as Element | null)?.closest?.('.cm-live-table')) onPaste(event);
}}></div>
