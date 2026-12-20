<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { useDialogStack, type DialogEntry } from '../lib/dialog-stack.svelte';

  interface Props {
    /** Unique within the stack; also used as the element id. */
    id: string;
    /** `alertdialog` for interruptions that need a decision. */
    role?: 'dialog' | 'alertdialog';
    /** Panel classes (settings-modal, conflict-modal, ...). */
    class?: string;
    label?: string;
    labelledby?: string;
    describedby?: string;
    busy?: boolean;
    /** When false, Escape and backdrop clicks are ignored. */
    dismissible?: boolean;
    /** Requested close (Escape, backdrop click). The owner unmounts the dialog. */
    onClose?: () => void;
    children: Snippet;
  }

  let {
    id,
    role = 'dialog',
    class: className = '',
    label,
    labelledby,
    describedby,
    busy = false,
    dismissible = true,
    onClose,
    children,
  }: Props = $props();

  const stack = useDialogStack();
  let element: HTMLDialogElement | undefined = $state();
  let pointerStartedOnBackdrop = false;

  function pointerIsOutside(event: MouseEvent, target: HTMLElement): boolean {
    const rect = target.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right
      || event.clientY < rect.top || event.clientY > rect.bottom;
  }

  function openModal(target: HTMLDialogElement): void {
    if (typeof target.showModal === 'function') {
      if (!target.open) target.showModal();
    } else {
      // jsdom and very old WebViews: keep the dialog visible and accessible.
      target.setAttribute('open', '');
    }
  }

  onMount(() => {
    const target = element;
    if (!target) return;
    const opener = stack.resolveOpener();
    let closing = false;
    const entry: DialogEntry = {
      id,
      native: true,
      dismissible: () => dismissible,
      close: () => onClose?.(),
      opener,
    };
    openModal(target);
    // `autofocus` on a child is not honoured while the dialog is detached, so
    // an explicit data-autofocus marker picks the primary control.
    const preferred = target.querySelector<HTMLElement>('[data-autofocus]:not([disabled])');
    if (preferred) preferred.focus();
    const release = stack.push(entry);

    // The platform can close a modal dialog on its own (a second Escape in
    // Chromium bypasses a cancelled `cancel` event). The owner still considers
    // it open, so put it back instead of leaving the shell inert-free.
    const reopen = () => {
      if (closing || !target.isConnected) return;
      openModal(target);
    };
    target.addEventListener('close', reopen);

    return () => {
      closing = true;
      target.removeEventListener('close', reopen);
      release();
      if (typeof target.close === 'function' && target.open) target.close();
      else target.removeAttribute('open');
      queueMicrotask(() => {
        if (opener?.isConnected && !stack.hasNative) opener.focus();
      });
    };
  });
</script>

<dialog
  bind:this={element}
  {id}
  class={['app-dialog', className]}
  {role}
  aria-modal="true"
  aria-label={label}
  aria-labelledby={labelledby}
  aria-describedby={describedby}
  aria-busy={busy || undefined}
  tabindex="-1"
  oncancel={(event) => { event.preventDefault(); stack.requestClose(id); }}
  onpointerdown={(event) => {
    pointerStartedOnBackdrop = event.target === event.currentTarget
      && pointerIsOutside(event, event.currentTarget);
  }}
  onclick={(event) => {
    if (event.target !== event.currentTarget) return;
    if (pointerStartedOnBackdrop && pointerIsOutside(event, event.currentTarget)) stack.requestClose(id);
    pointerStartedOnBackdrop = false;
  }}
>
  {@render children()}
</dialog>
