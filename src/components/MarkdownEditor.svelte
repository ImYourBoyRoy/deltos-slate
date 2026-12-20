<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte';
  import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
    import type { ViewUpdate } from '@codemirror/view';
  import type { Decoration as CodeMirrorDecoration } from '@codemirror/view';
  import { sourceCompletionContext } from '../lib/source-completions';
  import { spellcheckContentAttributes } from '../lib/spellcheck';
  import type { SlashCommand } from '../lib/slash';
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
    findMatches?: TextRange[];
    activeFindMatch?: TextRange | null;
    hoveredSourceSelection?: TextRange | null;
    externalSourceSelection?: TextRange | null;
    onHover?: (from: number | null, to: number | null) => void;
    onContextMenu?: (from: number, to: number, clientX: number, clientY: number) => void;
    onOpenLink?: (target: string) => void;
    onSourceSlashCommand?: (command: SlashCommand, selection: TextRange) => void;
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
    findMatches = [],
    activeFindMatch = null,
    hoveredSourceSelection = null,
    externalSourceSelection = null,
    onHover = () => undefined,
    onContextMenu = () => undefined,
    onOpenLink = () => undefined,
    onSourceSlashCommand = () => undefined,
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
  let applyFindHighlights = $state.raw<((matches: TextRange[], active: TextRange | null, hover: TextRange | null) => void) | undefined>();
  let lastScrolledFindMatch = '';
  let lastFindHighlightsKey = '';
  let scrollSelectionIntoView: ((from: number, to: number) => void) | undefined;
  let pendingHoverPoint: { x: number; y: number } | null | undefined;
  let hoverSchedule: (() => void) | undefined;
  let applyEditorSpellcheck = $state.raw<((enabled: boolean, locale: string) => void) | undefined>();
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
    const [{ EditorState, Compartment, StateEffect, StateField, RangeSetBuilder }, { EditorView, Decoration, keymap, lineNumbers, highlightActiveLine, drawSelection }, { defaultKeymap, history, indentWithTab }, { markdown }, { syntaxHighlighting, HighlightStyle }, { autocompletion }, { tags }] = await Promise.all([
      import('@codemirror/state'),
      import('@codemirror/view'),
      import('@codemirror/commands'),
      import('@codemirror/lang-markdown'),
      import('@codemirror/language'),
      import('@codemirror/autocomplete'),
      // Only the highlight style needs the tag table; keep it out of the
      // eagerly loaded application chunk with the rest of CodeMirror.
      import('@lezer/highlight'),
    ]);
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
    const sourceCompletion = (context: CompletionContext): CompletionResult | null => {
      const sourcePosition = editorOffsetToSourceOffset(editorSource, context.pos, lineEnding);
      const completion = sourceCompletionContext(editorSource, sourcePosition, profile, headingSlugs, context.explicit, completionPaths);
      if (!completion) return null;
      return {
        from: sourceOffsetToEditorOffset(editorSource, completion.from, lineEnding),
        options: completion.options.map((option) => ({
          label: option.label,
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
        validFor: completion.validFor,
      };
    };

    const separator = lineEnding === 'CRLF' ? '\r\n' : lineEnding === 'CR' ? '\r' : '\n';
    const state = EditorState.create({
      doc: source,
      extensions: [
        EditorState.lineSeparator.of(separator),
        lineNumbers(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        markdown(),
        syntaxHighlighting(markdownHighlightStyle, { fallback: true }),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': 'Markdown source' }),
        // The source pane is often mounted beside the rendered editor. Keep
        // the browser dictionary off until CodeMirror actually owns focus so
        // large source updates do not trigger a second full-text scan while a
        // user is typing in the rendered surface.
        spellcheckCompartment.of(EditorView.contentAttributes.of(spellcheckContentAttributes(false, spellcheckLocale))),
        // Undo/redo is owned by the application so source edits and visual
        // range patches share one history and render lifecycle.
        keymap.of([...defaultKeymap, indentWithTab]),
        autocompletion({ override: [sourceCompletion], activateOnTyping: true }),
        findHighlightField,
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (update.docChanged) {
            // CodeMirror keeps LF internally when lineSeparator is CRLF. Map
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
      view?.dispatch({
        effects: EditorView.scrollIntoView(from, { y: 'center', yMargin: 72 }),
      });
    };
    editorHost.addEventListener('click', handleModifiedLinkClick);
    editorSource = untrack(() => source);
    applyFindHighlights = (matches, active, hover) => {
      const activeKey = active ? `${active.from}:${active.to}` : '';
      const hoverKey = hover ? `${hover.from}:${hover.to}` : '';
      const highlightsKey = `${matches.map((match) => `${match.from}:${match.to}`).join(',')}|${activeKey}|${hoverKey}`;
      if (highlightsKey === lastFindHighlightsKey) return;
      lastFindHighlightsKey = highlightsKey;
      view?.dispatch({
        effects: setFindHighlights.of(matches.map((match) => ({
          ...match,
          className: `${match.from}:${match.to}` === activeKey ? 'cm-find-match-active' : 'cm-find-match',
        })).concat(hover && !matches.some((match) => match.from === hover.from && match.to === hover.to)
          ? [{ ...hover, className: 'cm-map-hover' }]
          : [])),
      });
    };
    if (untrack(() => autofocus)) view.focus();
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
    const separatorMode = lineEnding;
    if (!currentView || !applyHighlights) return;
    untrack(() => {
      // Each conversion is a binary search against a per-source CR index, so a
      // large find result list no longer costs O(matches x document length).
      const toEditor = (range: TextRange) => sourceSelectionToEditorSelection(editorSource, range, separatorMode);
      const editorFindMatches = matches.map(toEditor);
      const editorActiveFind = activeMatch ? toEditor(activeMatch) : null;
      const editorHover = hover ? toEditor(hover) : null;
      applyHighlights(editorFindMatches, editorActiveFind, editorHover);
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

  onDestroy(() => {
    destroyed = true;
    flushScheduledHover();
    host?.removeEventListener('click', handleModifiedLinkClick);
    removeEditorFocusListeners?.();
    removeEditorFocusListeners = undefined;
    applyEditorSpellcheck = undefined;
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

<div class="editor-host" bind:this={host} role="region" aria-label="Markdown source editor" oncontextmenu={(event) => {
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
}} onpointerleave={() => scheduleHover(null)} onpaste={onPaste}></div>
