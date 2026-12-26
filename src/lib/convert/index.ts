// ./src/lib/convert/index.ts
// Opening documents of other apps. The shell imports only this small file; the dialogs and
// converters load the first time one is needed.
import type { DialogStack } from '../dialog-stack.svelte';
import type { CompatibilityTarget, MarkdownProfile, OpenedDocument, PathGrant } from '../types';

/** What the flow needs from the app shell. */
export interface ImportHost {
  stack: DialogStack;
  readonly profile: MarkdownProfile;
  readonly compatibilityTarget: CompatibilityTarget;
  readonly allowRemoteImages: boolean;
  /** Phones save into "My documents"; computers ask for a place. */
  readonly phone: boolean;
  setStatus(message: string): void;
  /** Open the document that was just saved. */
  openSaved(grant: PathGrant): Promise<unknown>;
  /** Show the conversion as an unsaved document. */
  openUnsaved(title: string, load: () => Promise<OpenedDocument>): Promise<unknown>;
}

// One dialog at a time: a drop can hold several files.
let queue: Promise<void> = Promise.resolve();

function enqueue(host: ImportHost, run: (flow: typeof import('./flow')) => Promise<void>): Promise<void> {
  queue = queue
    .then(async () => run(await import('./flow')))
    .catch((error: unknown) => host.setStatus(String(error)));
  return queue;
}

/** Convert the file behind an `import` grant and show it. Resolves when its dialog closed. */
export function importFile(token: string, host: ImportHost): Promise<void> {
  return enqueue(host, (flow) => flow.importFile(token, host));
}

/** Ask for a link to a Google document. */
export function openGoogleLink(host: ImportHost, link = ''): Promise<void> {
  return enqueue(host, (flow) => flow.openGoogleLink(host, link));
}
