<script lang="ts">
  import type { Snippet } from 'svelte';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';

  /**
   * Modal sheet anchored to the bottom edge of the window (a centred dialog on
   * wide windows). Built on Dialog so Escape, scrim taps, focus trapping and the
   * dialog stack behave exactly like every other dialog. Mount it only while it
   * is open: `{#if open}<BottomSheet … />{/if}`.
   */
  let {
    id,
    title,
    onClose,
    children,
  }: { id: string; title: string; onClose: () => void; children: Snippet } = $props();
  const titleId = $derived(`${id}-title`);
</script>

<Dialog {id} class="bottom-sheet" labelledby={titleId} {onClose}>
  <div class="sheet-grabber" aria-hidden="true"></div>
  <header class="sheet-header">
    <h2 id={titleId}>{title}</h2>
    <button class="sheet-close" type="button" aria-label={`Close ${title}`} onclick={onClose}><Icon name="close" size={20} /></button>
  </header>
  <!-- The body takes the initial focus so the close button does not flash a focus ring on open. -->
  <div class="sheet-body" tabindex="-1" data-autofocus>{@render children()}</div>
</Dialog>

<style>
  /* Unlayered on purpose: dialog.css is unlayered and must be overridden here. */
  :global(dialog.app-dialog.bottom-sheet) {
    position: fixed;
    inset: auto 0 0 0;
    margin: 0 auto;
    width: min(100%, 560px);
    max-width: 100%;
    max-height: min(86dvh, 640px);
    padding: 0 0 max(8px, env(safe-area-inset-bottom, 0px));
    border: 0;
    border-radius: 20px 20px 0 0;
    color: var(--text);
    background: var(--panel);
    box-shadow: 0 -8px 32px rgba(0, 0, 0, .35);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: sheet-in 220ms cubic-bezier(.2, .8, .2, 1);
  }
  :global(dialog.app-dialog.bottom-sheet:not([open])) { display: none; }
  :global(dialog.app-dialog.bottom-sheet)::backdrop { background: color-mix(in srgb, #000 52%, transparent); }
  .sheet-grabber { flex: none; width: 36px; height: 4px; margin: 8px auto 0; border-radius: 2px; background: var(--border); }
  .sheet-header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 8px 4px 20px; min-height: 52px; }
  .sheet-header h2 { margin: 0; font-size: 1.0625rem; font-weight: 600; letter-spacing: 0; color: var(--heading); }
  .sheet-close { display: grid; place-items: center; width: 44px; height: 44px; border: 0; border-radius: 50%; color: var(--muted); background: transparent; cursor: pointer; }
  .sheet-close:active { background: var(--hover); }
  .sheet-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 8px 8px; }
  .sheet-body:focus { outline: none; }
  @keyframes sheet-in { from { transform: translateY(24px); opacity: 0; } to { transform: none; opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { :global(dialog.app-dialog.bottom-sheet) { animation: none; } }
  @media (min-width: 700px) and (min-height: 600px) {
    :global(dialog.app-dialog.bottom-sheet) { inset: 0; margin: auto; border-radius: 16px; max-height: 80dvh; }
  }
</style>
