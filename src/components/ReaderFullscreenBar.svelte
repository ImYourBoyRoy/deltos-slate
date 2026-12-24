<script lang="ts" module>
  /** How long the phone overlay stays up after the last touch. */
  export const OVERLAY_HIDE_MS = 4000;
</script>

<script lang="ts">
  import { layout } from '../lib/layout-policy.svelte';
  import Icon from './Icon.svelte';
  import ReadingQuickControls from './ReadingQuickControls.svelte';

  let {
    title,
    summary = '',
    hasOutline = true,
    leftCollapsed,
    rightCollapsed,
    onToggleLeft,
    onToggleRight,
    onExit,
    onFind,
    onOutline,
    onOpenSettings,
  }: {
    title: string;
    /** Phone: "42% · 3 min left", shown under the title. */
    summary?: string;
    hasOutline?: boolean;
    leftCollapsed: boolean;
    rightCollapsed: boolean;
    onToggleLeft: () => void;
    onToggleRight: () => void;
    onExit: () => void;
    onFind?: () => void;
    onOutline?: () => void;
    onOpenSettings?: () => void;
  } = $props();

  // Phone overlay: hidden by a tap on the page, shown again by the next one, gone by itself after a few seconds.
  let shown = $state(true);
  let tuneOpen = $state(false);
  /** Bumped by every touch inside the overlay so the hide timer starts over. */
  let touches = $state(0);
  let overlay: HTMLElement | undefined = $state();

  /** Taps on these (or inside a dialog) keep their own meaning and never toggle the overlay. */
  const INTERACTIVE = 'a, button, input, textarea, select, summary, label, img, video, audio, canvas, svg, dialog, [role="button"], [role="link"], [role="checkbox"], [role="menuitem"], [contenteditable="true"], .cm-editor, .mermaid, .graphviz';

  $effect(() => {
    if (!layout.sidebarsAreDrawers) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (overlay?.contains(target)) return;
      if (target.closest(INTERACTIVE)) return;
      // Dragging a selection handle or finishing a long press is not a tap on the page.
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed) return;
      if (tuneOpen) { tuneOpen = false; return; }
      shown = !shown;
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  });

  $effect(() => {
    if (!layout.sidebarsAreDrawers || !shown || tuneOpen) return;
    void touches;
    const timer = setTimeout(() => { shown = false; }, OVERLAY_HIDE_MS);
    return () => clearTimeout(timer);
  });
</script>

{#if layout.sidebarsAreDrawers}
  <!-- Phone full screen: a slim translucent overlay on top of the page (it never moves the text). Tap the page to show or hide it. -->
  <div bind:this={overlay} class="reader-fullscreen-bar reader-fullscreen-bar-phone" class:is-hidden={!shown} inert={!shown} role="region" aria-label="Full screen reader controls" onpointerdown={() => { touches += 1; }}>
    <div class="reader-fullscreen-row">
      <button id="reader-fullscreen-exit" class="reader-fullscreen-exit" type="button" aria-label="Exit full screen" title="Exit full screen" onclick={onExit}><Icon name="fullscreenExit" size={24} /></button>
      <div class="reader-fullscreen-doc">
        <strong>{title}</strong>
        {#if summary}<span class="reader-fullscreen-progress">{summary}</span>{/if}
      </div>
      {#if onFind}<button type="button" aria-label="Find in document" title="Find in document" onclick={onFind}><Icon name="search" size={22} /></button>{/if}
      {#if onOutline}<button type="button" aria-label="Outline" title="Outline" disabled={!hasOutline} onclick={onOutline}><Icon name="outline" size={22} /></button>{/if}
      <button type="button" class="reader-fullscreen-text" aria-label="Reading text size" title="Reading text size" aria-expanded={tuneOpen} aria-controls="reader-fullscreen-tune" onclick={() => { tuneOpen = !tuneOpen; }}><span aria-hidden="true">Aa</span></button>
    </div>
    {#if tuneOpen}
      <div id="reader-fullscreen-tune" class="reader-fullscreen-tune">{#if onOpenSettings}<ReadingQuickControls {onOpenSettings} />{:else}<ReadingQuickControls />{/if}</div>
    {/if}
  </div>
{:else}
<div class="reader-fullscreen-bar" role="region" aria-label="Reader focus controls">
  <div class="reader-fullscreen-title">
    <strong>{title}</strong>
  </div>
  <div class="reader-fullscreen-actions">
    <button class="rf-toggle" type="button" aria-label={leftCollapsed ? 'Show files' : 'Hide files'} title={leftCollapsed ? 'Show files' : 'Hide files'} aria-pressed={!leftCollapsed} onclick={onToggleLeft}><Icon name="sidebarLeft" size={18} /></button>
    <button class="rf-toggle" type="button" aria-label={rightCollapsed ? 'Show inspect' : 'Hide inspect'} title={rightCollapsed ? 'Show inspect' : 'Hide inspect'} aria-pressed={!rightCollapsed} onclick={onToggleRight}><Icon name="sidebarRight" size={18} /></button>
    <button id="reader-fullscreen-exit" class="reader-fullscreen-exit" type="button" onclick={onExit}>Exit focus <kbd>F11</kbd></button>
  </div>
</div>
{/if}
