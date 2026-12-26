// ./src/lib/convert/flow.ts
// From a chosen file or link to the dialog that shows the result, and on to a document.
import { mount, unmount, type Component } from 'svelte';
import ConvertDialog from '../../components/ConvertDialog.svelte';
import GoogleLinkDialog from '../../components/GoogleLinkDialog.svelte';
import { DIALOG_STACK_CONTEXT } from '../dialog-stack.svelte';
import {
  convertGoogleLink, convertImport, discardConverted, openConverted, renderSource, saveConverted, stageConvertedHtml,
  type ConvertedInfo,
} from '../ipc';
import type { ImportHost } from './index';

/** Show a dialog until it reports a result, then remove it. */
function show<Props extends Record<string, any>, Result>(
  component: Component<Props>,
  host: ImportHost,
  props: (finish: (result: Result) => void) => Props,
): Promise<Result> {
  return new Promise((resolve) => {
    let finished = false;
    const instance: Record<string, unknown> = mount(component, {
      target: document.body,
      context: new Map([[DIALOG_STACK_CONTEXT, host.stack]]),
      props: props((result) => {
        if (finished) return;
        finished = true;
        void unmount(instance).then(() => resolve(result));
      }),
    });
  });
}

type Choice = 'closed' | 'read' | { google: { name: string; link: string } } | { saved: Awaited<ReturnType<typeof saveConverted>> };

async function showConversion(host: ImportHost, load: () => Promise<ConvertedInfo | { google: { name: string; link: string } }>): Promise<Choice> {
  let info: ConvertedInfo | undefined;
  let closed = false;
  const choice = await show<import('svelte').ComponentProps<typeof ConvertDialog>, Choice>(ConvertDialog, host, (finish) => ({
    phone: host.phone,
    allowRemoteImages: host.allowRemoteImages,
    profile: host.profile,
    render: async (markdown: string, documentId: string) =>
      (await renderSource(markdown, host.profile, documentId, 'none', { skipFilesystemLint: true })).html,
    load: async () => {
      const result = await load();
      if ('google' in result) {
        finish(result);
        return undefined;
      }
      // Closed while it was still converting: nobody will ask for it again.
      if (closed) await discardConverted(result.documentId);
      else info = result;
      return result;
    },
    onSave: async (format) => {
      if (!info) return;
      const saved = await saveConverted(info.documentId, format);
      if (saved) finish({ saved });
    },
    onRead: () => finish('read'),
    onClose: () => { closed = true; finish('closed'); },
  }));
  if (!info) return choice;
  const { documentId, title } = info;
  if (choice === 'read') {
    await host.openUnsaved(title, () => openConverted(documentId, host.profile, host.compatibilityTarget));
  } else {
    await discardConverted(documentId);
    if (typeof choice === 'object' && 'saved' in choice && choice.saved) await host.openSaved(choice.saved);
  }
  return choice;
}

export async function importFile(token: string, host: ImportHost): Promise<void> {
  const choice = await showConversion(host, async () => {
    const imported = await convertImport(token);
    if (imported.type === 'document') return imported;
    if (imported.type === 'google') return { google: imported };
    const { convertHtml } = await import('./html');
    const page = await convertHtml(imported.name, imported.html);
    return stageConvertedHtml(imported.name, page.markdown, page.images.map(({ name, base64 }) => ({ name, base64 })), page.notes);
  });
  if (typeof choice === 'object' && 'google' in choice) await openGoogleLink(host, choice.google.link, choice.google.name);
}

export async function openGoogleLink(host: ImportHost, link = '', name = ''): Promise<void> {
  const info = await show<import('svelte').ComponentProps<typeof GoogleLinkDialog>, ConvertedInfo | undefined>(GoogleLinkDialog, host, (finish) => {
    let closed = false;
    return {
      link,
      name,
      onFetch: async (address: string) => {
        const result = await convertGoogleLink(address);
        if (closed) await discardConverted(result.documentId);
        else finish(result);
      },
      onClose: () => { closed = true; finish(undefined); },
    };
  });
  if (info) await showConversion(host, async () => info);
}
