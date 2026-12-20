<script lang="ts">
  import type { DocumentTabItem } from './DocumentTabs.svelte';
  import BottomSheet from './BottomSheet.svelte';
  import Icon from './Icon.svelte';

  /**
   * Phone replacement for the document tab strip: a sheet listing the open
   * documents (active one marked, unsaved dot, close button) plus the ways to
   * open another one. Mount only while open.
   */
  let {
    tabs,
    activeId,
    onSelect,
    onCloseDocument,
    onNew,
    onOpenFile,
    onClose,
  }: {
    tabs: DocumentTabItem[];
    activeId?: string | undefined;
    onSelect: (id: string) => void;
    onCloseDocument: (id: string) => void;
    onNew: () => void;
    onOpenFile: () => void;
    onClose: () => void;
  } = $props();

  // Nothing left to switch between: the sheet has no purpose.
  $effect(() => {
    if (tabs.length === 0) onClose();
  });

  function choose(id: string) {
    onClose();
    if (id !== activeId) onSelect(id);
  }
</script>

<BottomSheet id="document-switcher" title="Open documents" {onClose}>
  <ul class="nav-sheet-list document-switcher-list" aria-label="Open documents">
    {#each tabs as tab (tab.id)}
      <li class="nav-sheet-item" class:current={tab.id === activeId}>
        <button class="nav-sheet-row switcher-main" type="button" aria-current={tab.id === activeId ? 'true' : undefined} aria-label={tab.title + (tab.dirty ? ' (unsaved changes)' : '') + (tab.id === activeId ? ', current document' : '')} onclick={() => choose(tab.id)}>
          <span class="nav-sheet-icon"><Icon name="file" size={24} /></span>
          <span class="nav-sheet-label">{tab.title}</span>
          {#if tab.dirty}<span class="dirty-dot" aria-hidden="true"></span>{/if}
          {#if tab.id === activeId}<span class="nav-sheet-trailing" aria-hidden="true"><Icon name="check" size={20} /></span>{/if}
        </button>
        <button class="nav-sheet-action" type="button" aria-label={`Close ${tab.title}`} onclick={() => onCloseDocument(tab.id)}><Icon name="close" size={20} /></button>
      </li>
    {/each}
  </ul>
  <ul class="nav-sheet-list document-switcher-more">
    <li><button class="nav-sheet-row" type="button" onclick={() => { onClose(); onOpenFile(); }}><span class="nav-sheet-icon"><Icon name="folder" size={24} /></span><span class="nav-sheet-label">Open another file</span></button></li>
    <li><button class="nav-sheet-row" type="button" onclick={() => { onClose(); onNew(); }}><span class="nav-sheet-icon"><Icon name="plus" size={24} /></span><span class="nav-sheet-label">New document</span></button></li>
  </ul>
</BottomSheet>
