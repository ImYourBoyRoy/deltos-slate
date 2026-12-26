/* ./src/lib/long-press.test.ts */
import { describe, expect, it } from 'vitest';
import { pressActionFor } from './long-press';

function on(html: string, selector: string, pointerType = 'touch', android = true) {
  document.body.innerHTML = html;
  const event = { target: document.querySelector(selector), pointerType };
  return pressActionFor(event, android);
}

describe('pressActionFor', () => {
  const view = '<div class="markdown-view"><p>Text <a href="#x"><b>link</b></a></p></div>';
  it('leaves text and fields to the system on a phone', () => {
    expect(on(view, 'p')).toBe('system');
    expect(on('<input>', 'input')).toBe('system');
    expect(on('<div class="cm-content"><div class="cm-line">x</div></div>', '.cm-line')).toBe('system');
  });
  it('selects words in a link that is being edited', () => {
    expect(on('<div class="markdown-view"><p contenteditable="true"><a href="#x">link</a></p></div>', 'a')).toBe('system');
  });
  it('offers link and picture actions, and nothing on buttons', () => {
    expect(on(view, 'b')).toBe('target-menu');
    expect(on('<button>Save</button>', 'button')).toBe('nothing');
  });
  it('keeps the app menu for a mouse and on computers', () => {
    expect(on(view, 'p', 'mouse')).toBe('app-menu');
    expect(on(view, 'p', 'touch', false)).toBe('app-menu');
  });
});
