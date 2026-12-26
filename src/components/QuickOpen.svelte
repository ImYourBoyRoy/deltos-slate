<script lang="ts">
  /**
   * Search: one box for documents (by name and by what they say) and commands.
   * Documents come first; a command leads only when no document name fits. It
   * lists what the library already knows; opening still goes through grants.
   */
  import { highlightRuns, rankQuickOpen, type QuickOpenItem } from '../lib/library';
  import { layout } from '../lib/layout-policy.svelte';
  import { recentDocumentSummary } from '../lib/recent-documents';
  import type { PaletteEntry } from '../lib/command-registry';
  import type { SearchResult } from '../lib/types';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    items: readonly QuickOpenItem[];
    onOpen: (item: QuickOpenItem) => void;
    onClose: () => void;
    /** Shown when a pinned file is gone and cannot be opened. */
    onMissing?: (item: QuickOpenItem) => void;
    /** Commands whose name fits the text. */
    commands?: (query: string) => readonly PaletteEntry[];
    /** Documents that contain the text. */
    findText?: ((query: string) => Promise<readonly SearchResult[]>) | undefined;
    onOpenText?: (result: SearchResult) => void;
  }

  let { items, onOpen, onClose, onMissing, commands = () => [], findText, onOpenText }: Props = $props();

  let query = $state('');
  let index = $state(0);
  let listElement = $state<HTMLElement>();

  const FILES_WHILE_SEARCHING = 8;
  const TEXT_LIMIT = 8;
  const COMMAND_LIMIT = 6;

  const words = $derived(query.trim());
  let hits = $state.raw<readonly SearchResult[]>([]);
  let searching = $state(false);

  type Row =
    | { kind: 'file'; entry: ReturnType<typeof rankQuickOpen>[number] }
    | { kind: 'text'; result: SearchResult }
    | { kind: 'command'; command: PaletteEntry };
  interface Group { name: string; rows: Row[] }

  const files = $derived(rankQuickOpen(items, query));
  const groups = $derived.by<Group[]>(() => {
    const documents: Group = { name: 'Documents', rows: (words ? files.slice(0, FILES_WHILE_SEARCHING) : files).map((entry) => ({ kind: 'file', entry })) };
    if (!words) return [documents].filter((group) => group.rows.length);
    const text: Group = { name: 'In your documents', rows: hits.slice(0, TEXT_LIMIT).map((result) => ({ kind: 'text', result })) };
    const actions: Group = { name: 'Commands', rows: commands(words).slice(0, COMMAND_LIMIT).map((command) => ({ kind: 'command', command })) };
    const named = files.some((entry) => entry.item.label.toLowerCase().includes(words.toLowerCase()));
    return (named ? [documents, text, actions] : [actions, documents, text]).filter((group) => group.rows.length);
  });
  const rows = $derived(groups.flatMap((group) => group.rows));
  const position = $derived(Math.min(index, rows.length - 1));
  const activeId = $derived(rows.length ? `quick-open-option-${position}` : undefined);
  const status = $derived(
    rows.length ? `${rows.length} result${rows.length === 1 ? '' : 's'}` : searching ? 'Searching…' : words ? 'Nothing found' : 'Nothing to open yet',
  );

  $effect(() => {
    const wanted = words;
    hits = [];
    searching = false;
    if (!findText || wanted.length < 2) return;
    const search = findText;
    searching = true;
    let current = true;
    const timer = window.setTimeout(() => {
      search(wanted).then((found) => { if (current) hits = found; }, () => undefined).finally(() => { if (current) searching = false; });
    }, 180);
    return () => { current = false; window.clearTimeout(timer); };
  });

  $effect(() => {
    void query;
    index = 0;
  });

  $effect(() => {
    if (!listElement || !activeId) return;
    listElement.querySelector<HTMLElement>(`[id="${activeId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  });

  function choose(at: number) {
    const row = rows[at];
    if (!row) return;
    if (row.kind === 'command') {
      onClose();
      row.command[1]();
      return;
    }
    if (row.kind === 'text') {
      onOpenText?.(row.result);
      return;
    }
    const { entry } = row;
    if (entry.item.missing) {
      onMissing?.(entry.item);
      return;
    }
    onOpen(entry.item);
  }

  function onKeydown(event: KeyboardEvent) {
    const last = rows.length - 1;
    switch (event.key) {
      case 'ArrowDown': event.preventDefault(); if (last >= 0) index = Math.min(last, index + 1); break;
      case 'ArrowUp': event.preventDefault(); if (last >= 0) index = Math.max(0, index - 1); break;
      case 'Home': if (event.ctrlKey || event.metaKey) { event.preventDefault(); index = 0; } break;
      case 'End': if (event.ctrlKey || event.metaKey) { event.preventDefault(); index = Math.max(0, last); } break;
      case 'PageDown': event.preventDefault(); if (last >= 0) index = Math.min(last, index + 8); break;
      case 'PageUp': event.preventDefault(); index = Math.max(0, index - 8); break;
      case 'Enter': event.preventDefault(); choose(index); break;
      default:
    }
  }

  // Phones never show raw paths (private imported copies live in an app folder the user cannot
  // browse): the detail line is the short context ("Opened file", "Journal") instead.
  const phoneDetail = (item: QuickOpenItem) => (item.kind === 'workspace' || !item.path ? item.detail : recentDocumentSummary(item.path).detail);
  const kindLabel = (item: QuickOpenItem) => (item.kind === 'pinned' ? 'Pinned' : item.kind === 'recent' ? 'Recent' : '');
</script>

{#snippet runs(text: string, hits: readonly number[])}
  {#each highlightRuns(text, hits) as run, position (position)}{#if run.hit}<mark class="quick-open-hit">{run.text}</mark>{:else}{run.text}{/if}{/each}
{/snippet}

<Dialog id="quick-open-dialog" class="quick-open" label="Search" {onClose}>
  <div class="palette-input quick-open-input">
    <Icon name="search" size={16} />
    <input
      id="quick-open-input"
      data-autofocus
      role="combobox"
      aria-expanded="true"
      aria-haspopup="listbox"
      aria-controls="quick-open-list"
      aria-autocomplete="list"
      aria-activedescendant={activeId}
      aria-label="Search documents and commands"
      placeholder="Search documents and commands…"
      autocomplete="off"
      spellcheck="false"
      bind:value={query}
      onkeydown={onKeydown}
    />
    <!-- Phones have no Escape key: a visible way out (hidden on desktop by CSS). -->
    <button class="quick-open-close" type="button" aria-label="Close search" onclick={onClose}><Icon name="close" size={22} /></button>
  </div>
  <div id="quick-open-list" class="palette-list quick-open-list" role="listbox" aria-label="Results" bind:this={listElement}>
    {#each groups as group (group.name)}
      <div role="group" aria-label={group.name}>
        {#if words}<span class="quick-open-group" aria-hidden="true">{group.name}</span>{/if}
        {#each group.rows as row (row)}
          {@const at = rows.indexOf(row)}
          <button
            id={`quick-open-option-${at}`}
            class="quick-open-option"
            class:active={at === position}
            class:missing={row.kind === 'file' && row.entry.item.missing}
            type="button"
            role="option"
            tabindex="-1"
            aria-selected={at === position}
            aria-disabled={row.kind === 'file' && row.entry.item.missing ? 'true' : undefined}
            title={row.kind === 'file' && !layout.sidebarsAreDrawers ? row.entry.item.path : undefined}
            onmousemove={() => { index = at; }}
            onclick={() => choose(at)}
          >
            {#if row.kind === 'file'}
              {@const { item, labelHits, detailHits } = row.entry}
              <span class="quick-open-icon" aria-hidden="true"><Icon name={item.kind === 'pinned' ? 'star' : 'file'} size={15} /></span>
              <span class="quick-open-copy">
                <span class="quick-open-name">{@render runs(item.label, labelHits)}</span>
                {#if item.missing}
                  <span class="quick-open-detail">File not found</span>
                {:else if layout.sidebarsAreDrawers}
                  {#if phoneDetail(item)}<span class="quick-open-detail">{phoneDetail(item)}</span>{/if}
                {:else if item.detail}
                  <span class="quick-open-detail">{@render runs(item.detail, detailHits)}</span>
                {/if}
              </span>
              {#if kindLabel(item)}<span class="quick-open-kind">{kindLabel(item)}</span>{/if}
            {:else if row.kind === 'text'}
              <span class="quick-open-icon" aria-hidden="true"><Icon name="search" size={15} /></span>
              <span class="quick-open-copy">
                <span class="quick-open-name">{row.result.title || row.result.relativePath}</span>
                <span class="quick-open-detail">{row.result.snippet.replace(/\[([^\][]*)\]/g, '$1').replace(/(^|\s)#{1,6}\s/g, '$1').replace(/\*\*|__|`/g, '').replace(/\|?(?:\s*:?-{3,}:?\s*\|)+/g, ' ').replace(/\s*\|[\s|]*/g, ' · ').replace(/^ · | · $/g, '')}</span>
              </span>
            {:else}
              <span class="quick-open-icon" aria-hidden="true"><Icon name="chevronRight" size={15} /></span>
              <span class="quick-open-copy"><span class="quick-open-name">{row.command[0]}</span></span>
              {#if row.command[2]}<span class="quick-open-kind">{row.command[2]}</span>{/if}
            {/if}
          </button>
        {/each}
      </div>
    {/each}
    {#if !rows.length && !searching}
      <p class="palette-empty">{words ? `Nothing found for “${words}”` : 'Documents you open or create will show up here.'}</p>
    {/if}
  </div>
  <div class="palette-footer"><span><kbd aria-hidden="true" class="keycap keycap-up"></kbd><kbd aria-hidden="true" class="keycap keycap-down"></kbd> Navigate</span><span><kbd aria-hidden="true" class="keycap keycap-enter"></kbd> Open</span><span>Esc Close</span></div>
  <p class="visually-hidden" role="status" aria-live="polite">{status}</p>
</Dialog>
