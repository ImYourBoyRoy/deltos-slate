<script lang="ts">
  import { layout } from '../lib/layout-policy.svelte';
  import Icon from './Icon.svelte';

  let {
    title,
    leftCollapsed,
    rightCollapsed,
    onToggleLeft,
    onToggleRight,
    onExit,
  }: {
    title: string;
    leftCollapsed: boolean;
    rightCollapsed: boolean;
    onToggleLeft: () => void;
    onToggleRight: () => void;
    onExit: () => void;
  } = $props();
</script>

{#if layout.sidebarsAreDrawers}
  <!-- Phone: a quiet 48px app bar. Close on the leading edge, drawers on the trailing edge. -->
  <div class="reader-fullscreen-bar reader-fullscreen-bar-phone" role="region" aria-label="Reader focus controls">
    <button id="reader-fullscreen-exit" class="reader-fullscreen-exit" type="button" aria-label="Exit focus" title="Exit focus" onclick={onExit}><Icon name="close" size={24} /></button>
    <strong class="reader-fullscreen-doc">{title}</strong>
    <button type="button" aria-label={leftCollapsed ? 'Show files' : 'Hide files'} title={leftCollapsed ? 'Show files' : 'Hide files'} aria-pressed={!leftCollapsed} onclick={onToggleLeft}><Icon name="folder" size={22} /></button>
    <button type="button" aria-label={rightCollapsed ? 'Show inspect' : 'Hide inspect'} title={rightCollapsed ? 'Show inspect' : 'Hide inspect'} aria-pressed={!rightCollapsed} onclick={onToggleRight}><Icon name="outline" size={22} /></button>
  </div>
{:else}
<div class="reader-fullscreen-bar" role="region" aria-label="Reader focus controls">
  <div class="reader-fullscreen-title">
    <span class="eyebrow">Reader focus</span>
    <strong>{title}</strong>
  </div>
  <div class="reader-fullscreen-actions">
    <button type="button" aria-pressed={!leftCollapsed} onclick={onToggleLeft}>{leftCollapsed ? 'Show files' : 'Hide files'}</button>
    <button type="button" aria-pressed={!rightCollapsed} onclick={onToggleRight}>{rightCollapsed ? 'Show inspect' : 'Hide inspect'}</button>
    <button id="reader-fullscreen-exit" class="reader-fullscreen-exit" type="button" onclick={onExit}>Exit focus <kbd>F11</kbd></button>
  </div>
</div>
{/if}
