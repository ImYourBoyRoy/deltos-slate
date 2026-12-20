<script lang="ts">
  import { layout } from '../lib/layout-policy.svelte';
  import { recentDocumentName, recentDocumentSummary } from '../lib/recent-documents';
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
</script>

{#if layout.sidebarsAreDrawers}
  <!-- Phones: a bottom sheet with names and short context lines, never raw paths
       (private imported copies live under an app data folder the user cannot browse). -->
  <BottomSheet id="recent-sheet" title="Recent" {onClose}>
    {#if paths.length}
      <ul class="recent-sheet-list" aria-label="Recent Markdown files">
        {#each paths as path (path)}
          {@const summary = recentDocumentSummary(path)}
          <li class="recent-sheet-row">
            <button class="recent-sheet-open" type="button" disabled={openingPath === path} onclick={() => onOpen(path)}>
              <Icon name="file" size={24} />
              <span class="recent-sheet-copy">
                <span class="recent-sheet-name">{summary.name}</span>
                {#if summary.detail}<span class="recent-sheet-detail">{summary.detail}</span>{/if}
              </span>
            </button>
            <button class="recent-sheet-remove" type="button" disabled={openingPath === path} aria-label={`Remove ${summary.name} from recent files`} onclick={() => onRemove(path)}>
              <Icon name="close" size={20} />
            </button>
          </li>
        {/each}
      </ul>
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
        <button id="recent-close" class="icon-button" type="button" aria-label="Close Open Recent" onclick={onClose}>×</button>
      </div>
    </div>
    {#if paths.length}
      <div class="recent-list" aria-label="Recent Markdown files">
        {#each paths as path (path)}
          <div class="recent-item">
            <button class="recent-open" type="button" disabled={openingPath === path} onclick={() => onOpen(path)}>
              <span class="recent-name">{recentDocumentName(path)}</span>
              <span class="recent-path" title={path}>{path}</span>
            </button>
            <button class="recent-remove icon-button" type="button" disabled={openingPath === path} aria-label={`Remove ${recentDocumentName(path)} from recent files`} title="Remove from recent" onclick={() => onRemove(path)}>×</button>
          </div>
        {/each}
      </div>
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
