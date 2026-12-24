<script lang="ts">
  /**
   * Phone outline: the document's headings as a bottom sheet, opened from the Menu.
   * It reuses OutlineList (scroll-spy marks the heading under the reading line), opens
   * scrolled to that row, and closes itself before the reader scrolls, so the chosen
   * heading lands just below the app bar with nothing in front of it.
   */
  import { onMount } from 'svelte';
  import type { TocHeading } from '../lib/toc';
  import BottomSheet from './BottomSheet.svelte';
  import OutlineList from './OutlineList.svelte';

  interface Props {
    headings: readonly TocHeading[];
    activeSlug?: string | undefined;
    onSelect: (slug: string) => void;
    onClose: () => void;
  }

  let { headings, activeSlug, onSelect, onClose }: Props = $props();
  let list = $state<HTMLElement>();

  function select(slug: string) {
    onClose();
    onSelect(slug);
  }

  // Open with the current section in view (the first frame is the sheet's slide-in).
  onMount(() => {
    const frame = requestAnimationFrame(() => {
      list?.querySelector<HTMLElement>('[aria-current="location"]')?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  });
</script>

<BottomSheet id="outline-sheet" title="Outline" {onClose}>
  <div class="panel-list outline-sheet-list" bind:this={list}>
    <OutlineList {headings} {activeSlug} onSelect={select} emptyText="This document has no headings." />
  </div>
</BottomSheet>
