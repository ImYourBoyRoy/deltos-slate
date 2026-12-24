<script lang="ts">
  import { layout } from '../lib/layout-policy.svelte';
  import { recentDocumentName, recentDocumentSummary } from '../lib/recent-documents';
  import { groupRecent, RECENT_SHOWN } from '../lib/library';
  import { library } from '../lib/library.svelte';
  import { loadOpenedTimes, readingKey } from '../lib/reading-store';
  import { formatLastOpened } from '../lib/relative-time';
  import BottomSheet from './BottomSheet.svelte';
  import Icon from './Icon.svelte';

  let {
    paths = [],
    openingPath,
    onClose,
    onOpen,
    onRemove,
    onClear,
    onOpenFile,
  }: {
    paths?: string[];
    openingPath?: string | undefined;
    onClose: () => void;
    onOpen: (path: string) => void;
    onRemove: (path: string) => void;
    onClear: () => void;
    onOpenFile: () => void;
  } = $props();

  // Pinned files lead; they keep their place when older recents age out.
  const groups = $derived(groupRecent(paths, library.pinned));
  const hasAny = $derived(paths.length > 0 || groups.pinned.length > 0);
  // The phone sheet shows the newest few and offers the rest; the desktop dialog is the full list.
  const sheetRecent = $derived(library.showAllRecent ? groups.recent : groups.recent.slice(0, RECENT_SHOWN));
  const pinTitle = (path: string) => (library.isPinned(path) ? 'Unpin' : 'Pin to the top of Recent');
  const nameOf = (path: string) => (layout.sidebarsAreDrawers ? recentDocumentSummary(path).name : recentDocumentName(path));
  // When each file was last opened here (phone sheet detail line), from the reading-state store.
  let openedAt = $state<Record<string, number>>({});
  $effect(() => {
    const all = [...new Set([...groups.pinned.map((pin) => pin.path), ...paths])];
    if (!layout.sidebarsAreDrawers || !all.length) return;
    let current = true;
    void loadOpenedTimes(all).then((times) => {
      if (current) openedAt = Object.fromEntries(all.map((path, index) => [readingKey(path), times[index] ?? 0]));
    });
    return () => { current = false; };
  });
  const lastOpened = (path: string) => formatLastOpened(openedAt[readingKey(path)] ?? 0);
  const togglePin = (path: string) => void library.setPinned(path, !library.isPinned(path));
</script>

{#snippet sheetRow(path: string, pinnedRow: boolean, exists: boolean)}
  {@const summary = recentDocumentSummary(path)}
  <li class="recent-sheet-row" class:missing={!exists}>
    <button class="recent-sheet-open" type="button" disabled={openingPath === path || !exists} onclick={() => onOpen(path)}>
      <Icon name="file" size={24} />
      <span class="recent-sheet-copy">
        <span class="recent-sheet-name">{summary.name}</span>
        {#if !exists}<span class="recent-sheet-detail recent-missing">File not found</span>{:else if summary.detail || lastOpened(path)}<span class="recent-sheet-detail">{[summary.detail, lastOpened(path)].filter(Boolean).join(' · ')}</span>{/if}
      </span>
    </button>
    {#if exists}
      <button class="recent-sheet-pin" class:pinned={pinnedRow || library.isPinned(path)} type="button" aria-pressed={pinnedRow || library.isPinned(path)} disabled={openingPath === path} aria-label={`${library.isPinned(path) ? 'Unpin' : 'Pin'} ${summary.name}`} onclick={() => togglePin(path)}>
        <Icon name="star" size={22} />
      </button>
    {/if}
    {#if pinnedRow && !exists}
      <button class="recent-sheet-remove" type="button" aria-label={`Remove ${summary.name} from pinned files`} onclick={() => togglePin(path)}>
        <Icon name="close" size={20} />
      </button>
    {:else if !pinnedRow}
      <button class="recent-sheet-remove" type="button" disabled={openingPath === path} aria-label={`Remove ${summary.name} from recent files`} onclick={() => onRemove(path)}>
        <Icon name="close" size={20} />
      </button>
    {/if}
  </li>
{/snippet}

{#snippet dialogRow(path: string, pinnedRow: boolean, exists: boolean)}
  <div class="recent-item" class:missing={!exists}>
    <button class="recent-open" type="button" disabled={openingPath === path || !exists} onclick={() => onOpen(path)}>
      <span class="recent-name">{recentDocumentName(path)}</span>
      <span class="recent-path" title={path}>{exists ? path : `${path} (file not found)`}</span>
    </button>
    {#if exists}
      <button class="recent-pin icon-button" class:pinned={pinnedRow || library.isPinned(path)} type="button" aria-pressed={pinnedRow || library.isPinned(path)} disabled={openingPath === path} aria-label={`${library.isPinned(path) ? 'Unpin' : 'Pin'} ${nameOf(path)}`} title={pinTitle(path)} onclick={() => togglePin(path)}><Icon name="star" size={14} /></button>
    {/if}
    {#if pinnedRow && !exists}
      <button class="recent-remove icon-button" type="button" aria-label={`Remove ${recentDocumentName(path)} from pinned files`} title="Remove the pin" onclick={() => togglePin(path)}><Icon name="close" size={14} /></button>
    {:else if !pinnedRow}
      <button class="recent-remove icon-button" type="button" disabled={openingPath === path} aria-label={`Remove ${recentDocumentName(path)} from recent files`} title="Remove from recent" onclick={() => onRemove(path)}><Icon name="close" size={14} /></button>
    {/if}
  </div>
{/snippet}

{#if layout.sidebarsAreDrawers}
  <!-- Phones: a bottom sheet with names and short context lines, never raw paths
       (private imported copies live under an app data folder the user cannot browse). -->
  <BottomSheet id="recent-sheet" title="Recent" {onClose}>
    {#if hasAny}
      {#if groups.pinned.length}
        <p class="recent-group-title" id="recent-sheet-pinned-title">Pinned</p>
        <ul class="recent-sheet-list recent-sheet-pinned" aria-labelledby="recent-sheet-pinned-title">
          {#each groups.pinned as pin (pin.path)}
            {@render sheetRow(pin.path, true, pin.exists)}
          {/each}
        </ul>
      {/if}
      {#if sheetRecent.length}
        {#if groups.pinned.length}<p class="recent-group-title" id="recent-sheet-recent-title">Recent</p>{/if}
        <ul class="recent-sheet-list" aria-label="Recent Markdown files">
          {#each sheetRecent as path (path)}
            {@render sheetRow(path, false, true)}
          {/each}
        </ul>
      {/if}
      {#if groups.recent.length > RECENT_SHOWN}
        <button class="recent-show-all" type="button" aria-expanded={library.showAllRecent} onclick={() => { library.showAllRecent = !library.showAllRecent; }}>{library.showAllRecent ? 'Show fewer' : `Show all ${groups.recent.length}`}</button>
      {/if}
    {:else}
      <div class="recent-sheet-empty">
        <Icon name="documents" size={32} />
        <p>No recent documents yet.</p>
      </div>
    {/if}
    <div class="recent-sheet-actions">
      <button class="recent-sheet-action" type="button" onclick={onOpenFile}><Icon name="folder" size={24} /><span>Open file</span></button>
      {#if paths.length}
        <button class="recent-sheet-action recent-sheet-clear" type="button" disabled={Boolean(openingPath)} onclick={onClear}><Icon name="trash" size={24} /><span>Clear history</span></button>
      {/if}
    </div>
  </BottomSheet>
{:else}
<div class="modal-backdrop" role="presentation" onclick={(event) => event.target === event.currentTarget && onClose()}>
  <div class="recent-modal" role="dialog" aria-modal="true" aria-label="Open recent Markdown files" tabindex="-1">
    <div class="settings-header recent-header">
      <div><span class="eyebrow">File history</span><h2>Open Recent</h2></div>
      <div class="recent-header-actions">
        {#if paths.length}<button class="recent-clear" type="button" disabled={Boolean(openingPath)} onclick={onClear}>Clear history</button>{/if}
        <button id="recent-close" class="icon-button" type="button" aria-label="Close Open Recent" onclick={onClose}><Icon name="close" size={14} /></button>
      </div>
    </div>
    {#if hasAny}
      {#if groups.pinned.length}
        <div class="recent-list recent-list-pinned" role="group" aria-label="Pinned Markdown files">
          <div class="recent-group-title" aria-hidden="true">Pinned</div>
          {#each groups.pinned as pin (pin.path)}
            {@render dialogRow(pin.path, true, pin.exists)}
          {/each}
        </div>
      {/if}
      {#if groups.recent.length}
        <div class="recent-list" role="group" aria-label="Recent Markdown files">
          {#if groups.pinned.length}<div class="recent-group-title" aria-hidden="true">Recent</div>{/if}
          {#each groups.recent as path (path)}
            {@render dialogRow(path, false, true)}
          {/each}
        </div>
      {/if}
    {:else}
      <p class="recent-empty">No recent Markdown files are available.</p>
    {/if}
    <div class="recent-footer">
      <span>Only files that still exist are shown.</span>
      <button class="secondary-button" type="button" onclick={onOpenFile}>Open Markdown…</button>
    </div>
  </div>
</div>
{/if}
