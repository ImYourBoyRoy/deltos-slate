<script lang="ts">
  // ./src/components/EmptyState.svelte
  // One empty/error state for desktop surfaces: a quiet icon, a one-line title,
  // an optional sentence of detail, and an optional action. Calm by design: no
  // card, no illustration, no marketing copy.
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from './Icon.svelte';

  interface Props {
    icon?: IconName;
    title: string;
    detail?: string;
    /** `status` announces politely (a result list that came back empty); `alert` is for failures. */
    role?: 'status' | 'alert' | undefined;
    class?: string;
    children?: Snippet;
  }

  let { icon, title, detail, role, class: className = '', children }: Props = $props();
</script>

<div class={['empty-state', className]} {role}>
  {#if icon}<span class="empty-state-icon" aria-hidden="true"><Icon name={icon} size={24} strokeWidth={1.5} /></span>{/if}
  <p class="empty-state-title">{title}</p>
  {#if detail}<p class="empty-state-detail">{detail}</p>{/if}
  {#if children}<div class="empty-state-action">{@render children()}</div>{/if}
</div>
