import { fireEvent, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogStack } from '../dialog-stack.svelte';
import { importFile, openGoogleLink, type ImportHost } from './index';

const ipc = vi.hoisted(() => ({
  convertImport: vi.fn(), convertGoogleLink: vi.fn(), discardConverted: vi.fn(async () => undefined),
  openConverted: vi.fn(async () => ({})), saveConverted: vi.fn(), stageConvertedHtml: vi.fn(),
  renderSource: vi.fn(async (source: string) => ({ html: `<p>${source}</p>` })),
}));
vi.mock('../ipc', async (original) => ({ ...await original<typeof import('../ipc')>(), ...ipc }));

const LINK = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit';
const info = { documentId: 'untitled:1', name: 'Plan.docx', kind: 'Word document', title: 'Plan', markdown: 'Hello page', notes: ['Comments were left out.'] };
const button = (name: string) => screen.findByRole('button', { name, hidden: true });

function host() {
  return {
    stack: new DialogStack(), profile: 'github', compatibilityTarget: 'none', allowRemoteImages: false, phone: false,
    setStatus: vi.fn(), openSaved: vi.fn(async () => undefined),
    openUnsaved: vi.fn(async (_title: string, load: () => Promise<unknown>) => load()),
  } satisfies ImportHost;
}

describe('opening a document of another app', () => {
  // The converter loads on first use; on a busy machine that alone can outlast a findBy timeout.
  beforeAll(async () => { await (await import('./html')).convertHtml('a.html', '<p>a</p>'); }, 30_000);
  beforeEach(() => { ipc.convertImport.mockResolvedValue({ type: 'document', ...info }); });
  afterEach(() => { vi.clearAllMocks(); });

  it('shows the page and the notes, saves, and opens the saved document', async () => {
    const app = host();
    const grant = { token: 't2', kind: 'document' as const };
    ipc.saveConverted.mockResolvedValueOnce(null).mockResolvedValueOnce(grant);
    const done = importFile('t1', app);
    expect(await screen.findByText('Hello page')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Plan', hidden: true })).toBeTruthy();
    expect(screen.getByText('Comments were left out.')).toBeTruthy();
    expect(ipc.renderSource.mock.calls[0]?.slice(0, 3)).toEqual(['Hello page', 'github', 'untitled:1']);
    // Cancelling the save dialog keeps the result on screen.
    await fireEvent.click(await button('Save as Slate'));
    await waitFor(() => expect(ipc.saveConverted).toHaveBeenCalledWith('untitled:1', 'slate'));
    await waitFor(async () => expect((await button('Save as Markdown') as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(await button('Save as Markdown'));
    await done;
    expect(ipc.saveConverted).toHaveBeenLastCalledWith('untitled:1', 'md');
    expect(ipc.discardConverted).toHaveBeenCalledWith('untitled:1');
    expect(app.openSaved).toHaveBeenCalledWith(grant);
    expect(document.querySelector('dialog')).toBeNull();
    expect(app.stack.depth).toBe(0);
  });

  it('just reads it as an unsaved document', async () => {
    const app = host();
    const done = importFile('t1', app);
    await fireEvent.click(await button('Just read it'));
    await done;
    expect(app.openUnsaved.mock.calls[0]?.[0]).toBe('Plan');
    expect(ipc.openConverted).toHaveBeenCalledWith('untitled:1', 'github', 'none');
    expect(ipc.discardConverted).not.toHaveBeenCalled();
  });

  it('says why a file cannot be opened, and why a save failed', async () => {
    ipc.convertImport.mockRejectedValueOnce({ kind: 'Message', detail: 'This file is protected with a password.' });
    const done = importFile('t1', host());
    expect(await screen.findByText('This file is protected with a password.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save as Slate', hidden: true })).toBeNull();
    await fireEvent.click((await screen.findAllByRole('button', { name: 'Close', hidden: true })).at(-1)!);
    await done;

    ipc.saveConverted.mockRejectedValueOnce({ kind: 'Message', detail: 'The disk is full.' });
    const second = importFile('t1', host());
    await fireEvent.click(await button('Save as Slate'));
    expect((await screen.findByRole('alert', { hidden: true })).textContent).toBe('The disk is full.');
    await fireEvent.click(await button('Close'));
    await second;
  });

  it('throws a conversion away when the dialog was closed before it finished', async () => {
    let finish: (value: unknown) => void = () => undefined;
    ipc.convertImport.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const done = importFile('t1', host());
    await fireEvent.click(await button('Cancel'));
    await done;
    finish({ type: 'document', ...info });
    await waitFor(() => expect(ipc.discardConverted).toHaveBeenCalledWith('untitled:1'));
  });

  it('shows several files one after the other', async () => {
    const app = host();
    const first = importFile('a', app);
    const second = importFile('b', app);
    await screen.findByText('Hello page');
    expect(ipc.convertImport).toHaveBeenCalledTimes(1);
    await fireEvent.click(await button('Close'));
    await first;
    await screen.findByText('Hello page');
    expect(ipc.convertImport).toHaveBeenLastCalledWith('b');
    await fireEvent.click(await button('Close'));
    await second;
  });

  it('converts a web page here and hands it back to be stored', async () => {
    ipc.convertImport.mockResolvedValueOnce({ type: 'html', name: 'a.html', html: '<h1>Hi</h1>' });
    ipc.stageConvertedHtml.mockResolvedValueOnce(info);
    const done = importFile('t1', host());
    await screen.findByText('Hello page');
    expect(ipc.stageConvertedHtml).toHaveBeenCalledWith('a.html', '# Hi\n', [], []);
    await fireEvent.click(await button('Close'));
    await done;
  });

  it('contacts Google only after the button, and explains a refusal', async () => {
    ipc.convertImport.mockResolvedValueOnce({ type: 'google', name: 'Budget', link: LINK });
    const done = importFile('t1', host());
    const get = await button('Get it from Google');
    expect(screen.getByRole('heading', { name: /Budget/, hidden: true })).toBeTruthy();
    expect(ipc.convertGoogleLink).not.toHaveBeenCalled();
    ipc.convertGoogleLink.mockRejectedValueOnce({ kind: 'Network', detail: 'x', message: '{"kind":"Message","detail":"Share it with Anyone with the link."}' });
    await fireEvent.click(get);
    expect(await screen.findByText('Share it with Anyone with the link.')).toBeTruthy();
    ipc.convertGoogleLink.mockResolvedValueOnce(info);
    await fireEvent.click(await button('Get it from Google'));
    await screen.findByText('Hello page');
    expect(ipc.convertGoogleLink).toHaveBeenLastCalledWith(LINK);
    await fireEvent.click(await button('Close'));
    await done;
  });

  it('refuses an address that is not a Google document without sending it', async () => {
    const done = openGoogleLink(host());
    await fireEvent.input(await screen.findByLabelText('Link'), { target: { value: 'https://example.com/' } });
    await fireEvent.click(await button('Get it from Google'));
    expect((await screen.findByRole('alert', { hidden: true })).textContent).toMatch(/docs\.google\.com/);
    expect(ipc.convertGoogleLink).not.toHaveBeenCalled();
    await fireEvent.click(await button('Cancel'));
    await done;
  });
});
