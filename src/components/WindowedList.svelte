<script lang="ts" generics="T">
  /**
   * A list that renders only the rows near the viewport once it is long.
   *
   * Short lists (up to `threshold` rows) render every row with no wrapper, so
   * their markup is exactly what the caller wrote. A long list (an outline or
   * an issue list of a one-megabyte document has thousands of rows) becomes a
   * `role="list"`: each rendered row sits in a `listitem` that carries
   * `aria-setsize` / `aria-posinset` for the whole list, two spacers stand in
   * for the rows that are not built, and Up/Down/Home/End/PageUp/PageDown move
   * focus through the whole list (scrolling the row into the window first).
   * Row height is measured from the rows actually rendered, so wrapped text
   * only makes the scroll thumb slightly approximate.
   */
  import { onMount, tick, type Snippet } from 'svelte';
  import { findScroller } from '../lib/reading-position';

  interface Props {
    items: readonly T[];
    itemKey: (item: T, index: number) => string;
    row: Snippet<[T, number]>;
    /** Accessible name of the list when it is windowed. */
    label?: string;
    /** Rows above which the list is windowed. */
    threshold?: number;
    /** Rows rendered beyond the viewport on each side. */
    overscan?: number;
    /** Row height guess (px) used until real rows have been measured. */
    estimate?: number;
  }

  let { items, itemKey, row, label = 'List', threshold = 120, overscan = 12, estimate = 40 }: Props = $props();

  const count = $derived(items.length);
  const windowed = $derived(count > threshold);

  let list = $state<HTMLElement>();
  let rows = $state<HTMLElement>();
  let scroller: HTMLElement | null = null;
  let first = $state(0);
  let last = $state(0);
  let rowHeight = $state(0);
  const unit = $derived(rowHeight || estimate);
  const lastRow = $derived(last || overscan * 2);
  let measuredFor = -1;
  let frame: number | undefined;
  let observer: ResizeObserver | undefined;

  const from = $derived(Math.max(0, Math.min(first, count - 1)));
  const to = $derived(Math.max(from, Math.min(count, lastRow)));
  const visible = $derived(windowed ? items.slice(from, to).map((item, offset) => ({ item, index: from + offset })) : []);

  /** Distance from the scroller's content top to the first row's slot. */
  function listTop(): number {
    if (!list || !scroller) return 0;
    return list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }

  function measure(): void {
    if (!rows || !visible.length || measuredFor === count) return;
    const height = rows.getBoundingClientRect().height;
    if (height > 0) {
      rowHeight = Math.min(400, Math.max(16, height / visible.length));
      measuredFor = count;
    }
  }

  function update(): void {
    frame = undefined;
    if (!windowed || !scroller || !list) return;
    measure();
    const viewport = scroller.clientHeight || 600;
    const offset = scroller.scrollTop - listTop();
    const start = Math.max(0, Math.floor(offset / unit) - overscan);
    const end = Math.min(count, Math.ceil((offset + viewport) / unit) + overscan);
    if (start !== first || end !== last) {
      first = start;
      last = Math.max(end, start + 1);
    }
  }

  function schedule(): void {
    if (frame !== undefined || !windowed) return;
    frame = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(update) as unknown as number
      : (setTimeout(update, 16) as unknown as number);
  }

  /** Scroll so `index` is in view (rendering it first), optionally focusing its first control. */
  export async function scrollToIndex(index: number, options: { focus?: boolean; align?: 'nearest' | 'center' | 'start' } = {}): Promise<void> {
    const target = Math.max(0, Math.min(count - 1, index));
    if (!windowed) return;
    attach();
    first = Math.max(0, target - overscan);
    last = Math.min(count, target + overscan + 1);
    await tick();
    const slot = list?.querySelector<HTMLElement>(`[aria-posinset="${target + 1}"]`);
    if (slot) {
      if (options.align === 'center') slot.scrollIntoView?.({ block: 'center' });
      else if (options.align === 'start') slot.scrollIntoView?.({ block: 'start' });
      else slot.scrollIntoView?.({ block: 'nearest' });
      if (options.focus) slot.querySelector<HTMLElement>('button, a[href], [tabindex]')?.focus({ preventScroll: true });
    } else if (scroller) {
      scroller.scrollTop = listTop() + target * unit;
    }
    schedule();
  }

  const NAVIGATION_KEYS = ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'];

  function onKeydown(event: KeyboardEvent): void {
    if (!windowed || event.altKey || event.ctrlKey || event.metaKey || !NAVIGATION_KEYS.includes(event.key)) return;
    const slot = event.target instanceof Element ? event.target.closest<HTMLElement>('[aria-posinset]') : null;
    if (!slot || !list?.contains(slot)) return;
    // Only a row's main control moves through the list; a second button in the row keeps its own keys.
    if (event.target !== slot.querySelector('button, a[href], [tabindex]')) return;
    const at = Number(slot.getAttribute('aria-posinset')) - 1;
    const page = Math.max(1, Math.floor((scroller?.clientHeight ?? 400) / unit) - 1);
    const target = event.key === 'ArrowDown' ? at + 1
      : event.key === 'ArrowUp' ? at - 1
        : event.key === 'Home' ? 0
          : event.key === 'End' ? count - 1
            : event.key === 'PageDown' ? at + page
              : at - page;
    event.preventDefault();
    void scrollToIndex(target, { focus: true });
  }

  function attach(): void {
    if (scroller || !list) return;
    scroller = findScroller(list);
    scroller?.addEventListener('scroll', schedule, { passive: true });
    if (scroller && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(schedule);
      observer.observe(scroller);
    }
  }

  onMount(() => () => {
    scroller?.removeEventListener('scroll', schedule);
    observer?.disconnect();
    if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
  });

  // A different list (document switch, new issues) starts from a fresh measurement; the scroller is found once the list is long enough to need it.
  $effect(() => {
    void items;
    measuredFor = -1;
    if (windowed && list) {
      attach();
      schedule();
    }
  });
</script>

{#if windowed}
  <!-- Arrow keys on a row are handled for the whole list; the rows keep their own click and Tab behaviour. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div bind:this={list} class="windowed-list" role="list" aria-label={label} onkeydown={onKeydown}>
    <div class="windowed-spacer" aria-hidden="true" style:height={`${from * unit}px`}></div>
    <div bind:this={rows} class="windowed-rows">
      {#each visible as entry (itemKey(entry.item, entry.index))}
        <div class="windowed-item" role="listitem" aria-setsize={count} aria-posinset={entry.index + 1}>{@render row(entry.item, entry.index)}</div>
      {/each}
    </div>
    <div class="windowed-spacer" aria-hidden="true" style:height={`${Math.max(0, count - to) * unit}px`}></div>
  </div>
{:else}
  {#each items as item, index (itemKey(item, index))}{@render row(item, index)}{/each}
{/if}
