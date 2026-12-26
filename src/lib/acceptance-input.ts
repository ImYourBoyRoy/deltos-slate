/** Input probes for the packaged app: real editor input in the real webview, but not OS keyboard evidence. */
import type { EditorView } from '@codemirror/view';
import type { Tab } from './acceptance-runner-types';

export interface InputProbeDeps {
  getActiveTab(): Tab | undefined;
  getRenderedPane(): HTMLElement | null;
}

const frame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });

async function until(check: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) return false;
    await new Promise((resolve) => { window.setTimeout(resolve, 10); });
  }
  return true;
}

/** The mounted editor: the writing page, or the Markdown pane. */
export async function mountedEditor(selector: '.writing-pane' | '.source-pane', timeoutMs = 10_000): Promise<EditorView> {
  const { EditorView: View } = await import('@codemirror/view');
  let view: EditorView | null = null;
  await until(() => {
    const element = document.querySelector<HTMLElement>(`${selector} .cm-editor`);
    view = element ? View.findFromDOM(element) : null;
    return view !== null;
  }, timeoutMs);
  if (!view) throw new Error(`No editor is mounted in ${selector}`);
  return view;
}

function caretAfter(view: EditorView, text: string): void {
  const at = view.state.doc.toString().indexOf(text);
  if (at < 0) throw new Error(`The editor does not contain ${text}`);
  view.focus();
  view.dispatch({ selection: { anchor: at + text.length }, scrollIntoView: true });
}

/** The page puts its own caret right after it opens and after undo; the probe's comes after that. */
const settled = () => new Promise<void>((resolve) => { window.setTimeout(resolve, 150); });

/** Text goes in through the browser's own editing command, so the editor's input handling runs. */
async function insert(view: EditorView, text: string): Promise<void> {
  view.contentDOM.focus();
  if (!document.execCommand('insertText', false, text)) throw new Error('The webview refused text input');
  await frame();
  await frame();
}

export async function typeAfter(selector: '.writing-pane' | '.source-pane', probe: string, text: string): Promise<void> {
  const view = await mountedEditor(selector);
  await settled();
  caretAfter(view, probe);
  await frame();
  await insert(view, text);
}

/** Press Enter at the end of the paragraph holding `probe`, then keep typing. */
export async function continueAfterEnter(probe: string, text: string): Promise<void> {
  const view = await mountedEditor('.writing-pane');
  await settled();
  caretAfter(view, probe);
  view.dispatch({ selection: { anchor: view.state.doc.lineAt(view.state.selection.main.head).to } });
  await frame();
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
  await frame();
  await insert(view, text);
}

/** Compose text the way an input method does: the webview changes the page, the editor reads it back. */
export async function composeAfter(probe: string, text: string): Promise<void> {
  const view = await mountedEditor('.writing-pane');
  caretAfter(view, probe);
  await frame();
  const { node, offset } = view.domAtPos(view.state.selection.main.head);
  const target = node instanceof Text ? node : node.childNodes[Math.max(0, offset - 1)];
  const textNode = target instanceof Text ? target : target?.firstChild;
  if (!(textNode instanceof Text)) throw new Error('No text to compose in');
  const content = view.contentDOM;
  content.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
  content.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data: text }));
  textNode.insertData(node instanceof Text ? offset : textNode.data.length, text);
  content.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: text }));
  await frame();
  content.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: text }));
}

export async function probeComposition(deps: InputProbeDeps, probe: string, text: string): Promise<boolean> {
  await composeAfter(probe, text);
  return until(() => deps.getActiveTab()?.source.includes(text) ?? false);
}

/** From a letter typed in the Markdown pane to the page beside it showing that letter. */
export async function probeSplitInputLatency(deps: InputProbeDeps, probe: string, count: number): Promise<number> {
  if (count < 1) return Infinity;
  let total = 0;
  let typed = '';
  for (let index = 0; index < count; index += 1) {
    const view = await mountedEditor('.source-pane');
    caretAfter(view, `${probe}${typed}`);
    // A click and a key are separate events: let the page answer the caret before the letter comes.
    await frame();
    const start = performance.now();
    view.contentDOM.focus();
    if (!document.execCommand('insertText', false, 'x')) return Infinity;
    typed += 'x';
    const shown = await until(() => {
      const tab = deps.getActiveTab();
      return Boolean(tab?.renderedSource === tab?.source && deps.getRenderedPane()?.textContent?.includes(`${probe}${typed}`));
    });
    if (!shown) throw new Error(`Split edit ${index + 1} did not reach the page`);
    await frame();
    total += performance.now() - start;
  }
  return total / count;
}
