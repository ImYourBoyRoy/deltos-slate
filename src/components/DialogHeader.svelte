<script lang="ts">
  // ./src/components/DialogHeader.svelte
  // Title row shared by the confirmation dialogs: an optional status icon, one
  // sentence-case title, and an optional icon close button. Simple yes/no
  // confirmations omit the close button (their Cancel action is the exit).
  import Icon, { type IconName } from './Icon.svelte';

  interface Props {
    id: string;
    title: string;
    icon?: IconName;
    tone?: 'neutral' | 'warning' | 'danger';
    closeLabel?: string;
    onClose?: () => void;
    closeDisabled?: boolean;
  }

  let { id, title, icon, tone = 'neutral', closeLabel = 'Close', onClose, closeDisabled = false }: Props = $props();
</script>

<header class="dlg-header">
  {#if icon}<span class="dlg-icon" data-tone={tone} aria-hidden="true"><Icon name={icon} size={18} /></span>{/if}
  <h2 {id} class="dlg-title">{title}</h2>
  {#if onClose}<button class="icon-button dlg-close" type="button" aria-label={closeLabel} title={closeLabel} disabled={closeDisabled} onclick={onClose}><Icon name="close" size={16} /></button>{/if}
</header>
