<script lang="ts">
  /**
   * Quick Open: a keyboard-first switcher over pinned files, recent files and
   * the open workspace's files. Type to narrow (matching characters are
   * emphasised), Up/Down to move, Enter to open, Escape to leave. It only
   * lists what the library already knows; opening still goes through grants.
   */
  import { highlightRuns, rankQuickOpen, type QuickOpenItem } from '../lib/library';
  import { layout } from '../lib/layout-policy.svelte';
  import { recentDocumentSummary } from '../lib/recent-documents';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    items: readonly QuickOpenItem[];
    onOpen: (item: QuickOpenItem) => void;
    onClose: () => void;
    /** Shown when a pinned file is gone and cannot be opened. */
    onMissing?: (item: QuickOpenItem) => void;
  }

  let { items, onOpen, onClose, onMissing }: Props = $props();

  let query = $state('');
  let index = $state(0);
  let listElement = $state<HTMLElement>();

  const ranked = $derived(rankQuickOpen(items, query));
  const activeId = $derived(ranked.length ? `quick-open-option-${Math.min(index, ranked.length - 1)}` : undefined);
  const status = $derived(
    !items.length ? 'Nothing to open yet'
      : ranked.length ? `${ranked.length} file${ranked.length === 1 ? '' : 's'}`
        : 'No files match',
  );

  $effect(() => {
    void query;
    index = 0;
  });

  $effect(() => {
    if (!listElement || !activeId) return;
    listElement.querySelector<HTMLElement>(`[id="${activeId}"]`)?.scrollIntoView?.({ block: 'nearest' });
  });

  function choose(position: number) {
    const entry = ranked[position];
    if (!entry) return;
    if (entry.item.missing) {
      onMissing?.(entry.item);
      return;
    }
    onOpen(entry.item);
  }

  function onKeydown(event: KeyboardEvent) {
    const last = ranked.length - 1;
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
  // browse): the detail line is the short context ("Imported copy", "Journal") instead.
  const phoneDetail = (item: QuickOpenItem) => (item.kind === 'workspace' || !item.path ? item.detail : recentDocumentSummary(item.path).detail);
  const kindLabel = (item: QuickOpenItem) => (item.kind === 'pinned' ? 'Pinned' : item.kind === 'recent' ? 'Recent' : '');
</script>

{#snippet runs(text: string, hits: readonly number[])}
  {#each highlightRuns(text, hits) as run, position (position)}{#if run.hit}<mark class="quick-open-hit">{run.text}</mark>{:else}{run.text}{/if}{/each}
{/snippet}

<Dialog id="quick-open-dialog" class="quick-open" label="Quick open" {onClose}>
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
      aria-label="Open a file by name"
      placeholder="Open a file by name…"
      autocomplete="off"
      spellcheck="false"
      bind:value={query}
      onkeydown={onKeydown}
    />
    <!-- Phones have no Escape key: a visible way out (hidden on desktop by CSS). -->
    <button class="quick-open-close" type="button" aria-label="Close quick open" onclick={onClose}><Icon name="close" size={22} /></button>
  </div>
  <div id="quick-open-list" class="palette-list quick-open-list" role="listbox" aria-label="Files" bind:this={listElement}>
    {#each ranked as entry, position (entry.item.id)}
      <button
        id={`quick-open-option-${position}`}
        class="quick-open-option"
        class:active={position === Math.min(index, ranked.length - 1)}
        class:missing={entry.item.missing}
        type="button"
        role="option"
        tabindex="-1"
        aria-selected={position === Math.min(index, ranked.length - 1)}
        aria-disabled={entry.item.missing ? 'true' : undefined}
        title={layout.sidebarsAreDrawers ? undefined : entry.item.path}
        onmousemove={() => { index = position; }}
        onclick={() => choose(position)}
      >
        <span class="quick-open-icon" aria-hidden="true"><Icon name={entry.item.kind === 'pinned' ? 'star' : 'file'} size={15} /></span>
        <span class="quick-open-copy">
          <span class="quick-open-name">{@render runs(entry.item.label, entry.labelHits)}</span>
          {#if entry.item.missing}
            <span class="quick-open-detail">File not found</span>
          {:else if layout.sidebarsAreDrawers}
            {#if phoneDetail(entry.item)}<span class="quick-open-detail">{phoneDetail(entry.item)}</span>{/if}
          {:else if entry.item.detail}
            <span class="quick-open-detail">{@render runs(entry.item.detail, entry.detailHits)}</span>
          {/if}
        </span>
        {#if kindLabel(entry.item)}<span class="quick-open-kind">{kindLabel(entry.item)}</span>{/if}
      </button>
    {/each}
    {#if !ranked.length}
      <p class="palette-empty">{items.length ? `No files match “${query}”` : 'Open a folder or a file and it will appear here.'}</p>
    {/if}
  </div>
  <div class="palette-footer"><span><kbd aria-hidden="true" class="keycap keycap-up"></kbd><kbd aria-hidden="true" class="keycap keycap-down"></kbd> Navigate</span><span><kbd aria-hidden="true" class="keycap keycap-enter"></kbd> Open</span><span>Esc Close</span></div>
  <p class="visually-hidden" role="status" aria-live="polite">{status}</p>
</Dialog>
