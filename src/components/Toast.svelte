<script lang="ts">
  // ./src/components/Toast.svelte
  // Desktop snackbar for the shell's status message. One quiet row above the
  // status bar: tone icon, one line of text, a dismiss button. It is visual
  // only: the status bar's polite live region owns the announcement, so the
  // toast carries no live-region role of its own. The phone shell has its own
  // snackbar and never mounts this.
  import { onDestroy } from 'svelte';
  import { toastFor, type ToastInfo } from '../lib/status-message';
  import Icon, { type IconName } from './Icon.svelte';

  const EXIT_MS = 180;
  const ICONS: Record<ToastInfo['tone'], IconName> = { info: 'info', success: 'checkCircle', warning: 'warning', error: 'warning' };

  let { message, onDismiss }: { message: string; onDismiss: () => void } = $props();

  let shown = $state<ToastInfo | null>(null);
  let leaving = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const next = toastFor(message);
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (next) {
      shown = next;
      leaving = false;
    } else if (shown) {
      // Keep the last toast on screen while it fades out.
      leaving = true;
      timer = setTimeout(() => { shown = null; leaving = false; timer = undefined; }, EXIT_MS);
    }
  });

  onDestroy(() => { if (timer !== undefined) clearTimeout(timer); });
</script>

{#if shown}
  <div class="toast" class:leaving data-tone={shown.tone}>
    <Icon name={ICONS[shown.tone]} size={16} />
    <p class="toast-text">{shown.text}</p>
    <button class="icon-button toast-close" type="button" aria-label="Dismiss message" title="Dismiss" onclick={onDismiss}><Icon name="close" size={14} /></button>
  </div>
{/if}
