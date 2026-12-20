import { beforeEach, describe, expect, it, vi } from 'vitest';

const core = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => core);
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { defined } from '../test-support';
import { readImportGrant, saveClipboardImage } from './ipc';

describe('binary IPC wrappers', () => {
  beforeEach(() => core.invoke.mockReset());

  it('sends clipboard images as a raw body with percent-encoded headers', async () => {
    core.invoke.mockResolvedValueOnce({ relativePath: 'a.png', cleanupToken: 't' });
    await saveClipboardImage('id:abc', [1, 2, 3], 'png', 'my docs/ünï');

    const [command, body, options] = defined(core.invoke.mock.calls[0], 'invoke call');
    expect(command).toBe('save_clipboard_image');
    expect(body).toBeInstanceOf(Uint8Array);
    expect([...(body as Uint8Array)]).toEqual([1, 2, 3]);
    expect(options.headers).toEqual({
      documentId: 'id%3Aabc',
      extension: 'png',
      assetFolder: encodeURIComponent('my docs/ünï'),
    });
    expect(Object.values(options.headers as Record<string, string>).every((value) => /^[\x20-\x7e]*$/.test(value))).toBe(true);
  });

  it('passes a Uint8Array body through without copying it into a JSON array', async () => {
    core.invoke.mockResolvedValueOnce({});
    const bytes = new Uint8Array([9, 8]);
    await saveClipboardImage('doc', bytes, 'png', 'assets');
    expect(defined(core.invoke.mock.calls[0], 'invoke call')[1]).toBe(bytes);
  });

  it('returns import bytes from a binary response as a Uint8Array', async () => {
    core.invoke.mockResolvedValueOnce(new Uint8Array([104, 105]).buffer);
    const bytes = await readImportGrant('token');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(bytes)).toBe('hi');
  });
});
