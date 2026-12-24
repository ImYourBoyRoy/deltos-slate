<script lang="ts">
  /**
   * The document outline as a list of heading rows, with scroll-spy: the row
   * for the heading under the reader's reading line is marked
   * `aria-current="location"` and kept in view. It renders only the rows (no
   * wrapper), so it drops into any `.panel-list` - the desktop Inspect panel
   * today, a phone bottom sheet when the Menu mounts it. A long outline (a
   * one-megabyte document has thousands of headings) is windowed: only the rows
   * near the viewport exist, and the active row is scrolled to by index.
   */
  import { cssAttributeValue } from '../lib/app-dom';
  import type { TocHeading } from '../lib/toc';
  import WindowedList from './WindowedList.svelte';

  interface Props {
    headings: readonly TocHeading[];
    /** Slug of the heading under the reading line. */
    activeSlug?: string | undefined;
    onSelect: (slug: string) => void;
    /** Text shown when the document has no headings. */
    emptyText?: string;
  }

  let { headings, activeSlug, onSelect, emptyText = 'No headings in this document.' }: Props = $props();

  let marker: HTMLSpanElement | undefined;
  let windowedList: { scrollToIndex: (index: number, options?: { align?: 'nearest' | 'center' | 'start' }) => Promise<void> } | undefined;
  let openedAtActive = false;

  // Keep the active row visible without fighting the user: only when the
  // list itself is not being hovered or used.
  $effect(() => {
    const slug = activeSlug;
    if (!slug || !marker) return;
    const row = marker.parentElement?.querySelector<HTMLElement>(`.outline-row[data-slug="${cssAttributeValue(slug)}"]`);
    const list = (row ?? marker).closest<HTMLElement>('.panel-list');
    if (!row) {
      // Not built yet (a windowed outline): bring its slot into the window. The first time, centre it.
      const index = headings.findIndex((heading) => heading.slug === slug);
      if (index >= 0 && list && !list.matches(':hover') && !list.contains(document.activeElement)) {
        void windowedList?.scrollToIndex(index, { align: openedAtActive ? 'nearest' : 'center' });
        openedAtActive = true;
      }
      return;
    }
    openedAtActive = true;
    if (!list || list.matches(':hover') || list.contains(document.activeElement)) return;
    const rowBox = row.getBoundingClientRect();
    const listBox = list.getBoundingClientRect();
    if (rowBox.top < listBox.top || rowBox.bottom > listBox.bottom) row.scrollIntoView({ block: 'nearest' });
  });
</script>

<span bind:this={marker} hidden></span>
<WindowedList bind:this={windowedList} items={headings} itemKey={(heading) => heading.slug} label="Document outline">
  {#snippet row(heading)}
    <button
      class={'outline-row depth-' + heading.level}
      type="button"
      data-slug={heading.slug}
      aria-current={activeSlug === heading.slug ? 'location' : undefined}
      onclick={() => onSelect(heading.slug)}
    ><span class="outline-level">{heading.level}</span>{heading.text}</button>
  {/snippet}
</WindowedList>
{#if !headings.length}<p class="muted-copy">{emptyText}</p>{/if}
