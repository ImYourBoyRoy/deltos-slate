/**
 * The real application shell opening a large document from a pre-rendered MDRF
 * frame (`?frame=<name>` is fetched from `/__bench/<name>.bin`), with simulated
 * IPC. Used by scripts/measure_mount_tasks.mjs to profile mounting; never a
 * native filesystem test.
 */
import { mount } from 'svelte';
import '../../src/styles.css';

const callbacks = new Map<number, (value: unknown) => void>();
const events = new Map<string, number>();
let callbackId = 0;
const frameName = new URLSearchParams(location.search).get('frame') ?? '';
let frame: Promise<ArrayBuffer> | undefined;
const loadFrame = () => (frame ??= fetch(`/__bench/${frameName}.bin`).then((response) => response.arrayBuffer()));

Object.assign(window, {
  __MARKDOWN_DESKTOP_PERF_ENABLED__: true,
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => undefined },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback: (callback: (value: unknown) => void) => { callbacks.set(++callbackId, callback); return callbackId; },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      if (command === 'plugin:event|listen') { events.set(args.event as string, args.handler as number); return args.handler; }
      if (command === 'plugin:event|unlisten') { events.delete(args.event as string); return; }
      if (command === 'plugin:window|set_title') return;
      if (command === 'plugin:store|load') return 1;
      if (command === 'plugin:store|get') return [null, false];
      if (command === 'plugin:store|set') return;
      if (command === 'plugin:app|version') return '1.1.2';
      if (command === 'startup_paths') return [{ token: 'large-token', kind: 'document' }];
      if (command === 'open_document_grant' || command === 'read_document') {
        (window as unknown as { __openAt?: number }).__openAt ??= performance.now();
        return (await loadFrame()).slice(0);
      }
      if (command === 'acceptance_context') return { enabled: false };
      if (command === 'list_recovery' || command === 'lint_document_references' || command === 'validate_recent_document_paths') return [];
      if (command === 'inspect_document') return null;
      if (command === 'save_recovery' || command === 'clear_recovery' || command === 'discard_recovery') return;
      if (command === 'close_document' || command === 'set_update_shutdown_approval') return;
      if (command === 'plugin:updater|check') return null;
      throw new Error(`Unimplemented simulated IPC: ${command}`);
    },
  },
});
const { default: App } = await import('../../src/App.svelte');
mount(App, { target: document.querySelector<HTMLElement>('#app')! });
