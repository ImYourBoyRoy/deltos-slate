<script lang="ts" module>
  export type DocumentTabItem = { id: string; title: string; dirty: boolean };
  type TabAction = (id: string) => void;

  /** Stable DOM id for a document tab; a tabpanel can use it in aria-labelledby. */
  export function documentTabDomId(id: string): string {
    return `document-tab-${id}`;
  }

  /** Index a roving-focus key moves to, or null when the key is not a tab-navigation key. */
  export function nextTabIndex(key: string, current: number, count: number): number | null {
    if (count <= 0) return null;
    if (key === 'ArrowRight') return (current + 1) % count;
    if (key === 'ArrowLeft') return (current - 1 + count) % count;
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    return null;
  }
</script>

<script lang="ts">
  import Icon from './Icon.svelte';

  interface Props {
    tabs?: DocumentTabItem[];
    activeId?: string | undefined;
    onSelect: TabAction;
    onClose: TabAction;
    onNew: () => void;
    /** Optional id of the tabpanel the active tab controls. */
    panelId?: string;
  }

  let { tabs = [], activeId, onSelect, onClose, onNew, panelId }: Props = $props();

  let stripElement = $state<HTMLElement>();
  // The roving tab stop follows the active document; when nothing is active
  // (or the active id is gone) the first tab stays reachable.
  let tabStopId = $derived(tabs.some((tab) => tab.id === activeId) ? activeId : tabs[0]?.id);

  // Keep the active tab visible when the strip scrolls (phone widths, many tabs).
  // Only moves the strip itself, and only when it actually overflows.
  $effect(() => {
    const id = activeId;
    void tabs.length;
    const scroller = stripElement?.parentElement;
    if (!stripElement || !scroller || id === undefined || scroller.scrollWidth <= scroller.clientWidth) return;
    const tab = stripElement.querySelector<HTMLElement>(`[id="${CSS.escape(documentTabDomId(id))}"]`)?.closest<HTMLElement>('.document-tab');
    if (!tab) return;
    const edge = scroller.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    // The "new document" button may be sticky on the trailing edge; leave room for it.
    const trailing = scroller.querySelector<HTMLElement>(':scope > .new-tab')?.offsetWidth ?? 0;
    if (box.left < edge.left) scroller.scrollLeft += box.left - edge.left;
    else if (box.right > edge.right - trailing) scroller.scrollLeft += box.right - (edge.right - trailing);
  });

  function handleKeydown(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = tabs.findIndex((tab) => documentTabDomId(tab.id) === (event.currentTarget as HTMLElement).id);
    if (event.key === 'Delete' && current >= 0) {
      // The visible close button is a pointer affordance outside the
      // accessibility tree (a tablist may only own tabs); Delete is the
      // keyboard equivalent from the ARIA tabs pattern.
      const closing = tabs[current];
      if (closing !== undefined) {
        event.preventDefault();
        onClose(closing.id);
      }
      return;
    }
    const next = nextTabIndex(event.key, current, tabs.length);
    if (next === null || current < 0) return;
    const nextTab = tabs[next];
    if (nextTab === undefined) return;
    event.preventDefault();
    // Manual activation: arrows move focus only, Enter/Space (click) opens it.
    // Selecting a tab can trigger a document render, which should not happen
    // as a side effect of scanning across the strip.
    stripElement?.querySelector<HTMLElement>(`[id="${CSS.escape(documentTabDomId(nextTab.id))}"]`)?.focus();
  }
</script>

{#if tabs.length}
  <div class="document-tabs-bar">
    <div class="tabs-bar">
      <div class="tab-strip" role="tablist" aria-label="Open documents" style="display: contents" bind:this={stripElement}>
        {#each tabs as tab (tab.id)}
          <div class:active={activeId === tab.id} class="document-tab" role="presentation">
            <button id={documentTabDomId(tab.id)} class="document-tab-main" type="button" role="tab" aria-selected={activeId === tab.id} aria-controls={activeId === tab.id ? panelId : undefined} tabindex={tabStopId === tab.id ? 0 : -1} title={tab.title} aria-label={tab.title + (tab.dirty ? ' (unsaved changes)' : '')} onclick={() => onSelect(tab.id)} onkeydown={handleKeydown}><span class="tab-title">{tab.title}</span><span class:dirty={tab.dirty} class="tab-state" aria-hidden="true">{tab.dirty ? '•' : ''}</span></button>
            <button class="tab-close" type="button" tabindex="-1" aria-hidden="true" title="Close" onclick={() => onClose(tab.id)}><Icon name="close" size={12} strokeWidth={2} /></button>
          </div>
        {/each}
      </div>
      <button class="new-tab" type="button" aria-label="Create a new document" title="New document" onclick={onNew}><Icon name="plus" size={16} /></button>
    </div>
  </div>
{:else}
  <div class="document-tabs-bar empty-tabs-bar">
    <button class="new-tab" type="button" aria-label="Create a new document" title="New document" onclick={onNew}><Icon name="plus" size={16} /></button>
  </div>
{/if}
