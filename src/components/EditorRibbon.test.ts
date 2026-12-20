import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
import EditorRibbon from './EditorRibbon.svelte';

describe('EditorRibbon visual editing controls', () => {
  it('exposes an explicit Done action only while visual editing is active', async () => {
    const onDoneEditing = vi.fn();
    const { rerender } = render(EditorRibbon, {
      props: {
        editing: true,
        selection: { from: 0, to: 0 },
        onApply: vi.fn(),
        onSave: vi.fn(),
        onDoneEditing,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Done editing' }));
    expect(onDoneEditing).toHaveBeenCalledTimes(1);

    await rerender({ editing: false });
    expect(screen.queryByRole('button', { name: 'Done editing' })).toBeNull();
  });

  it('does not offer fence-language mutation for indented code', async () => {
    const { rerender } = render(EditorRibbon, {
      props: {
        editing: true,
        selection: { from: 0, to: 18 },
        blockSelection: { from: 0, to: 18 },
        selectedBlockKind: 'code_block',
        selectedBlockAttrs: { fenced: false, info: '' },
        onApply: vi.fn(),
        onSave: vi.fn(),
      },
    });

    await fireEvent.click(screen.getByRole('tab', { name: 'Block' }));
    const language = screen.getByRole('textbox', { name: 'Code fence language' }) as HTMLInputElement;
    const apply = screen.getByRole('button', { name: 'Apply language' }) as HTMLButtonElement;
    expect(language.disabled).toBe(true);
    expect(apply.disabled).toBe(true);
    expect(screen.getByText('Indented code is source-only')).toBeTruthy();

    await rerender({ selectedBlockAttrs: { fenced: true, info: '' } });
    expect((screen.getByRole('textbox', { name: 'Code fence language' }) as HTMLInputElement).disabled).toBe(false);
  });

  it('keeps every ribbon section directly visible and keyboard navigable', async () => {
    render(EditorRibbon, {
      props: {
        editing: true,
        selection: { from: 0, to: 0 },
        onApply: vi.fn(),
        onSave: vi.fn(),
      },
    });

    expect(screen.queryByText('Tabs')).toBeNull();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent))
      .toEqual(['Home', 'Insert', 'Layout', 'Block', 'Review']);

    await fireEvent.keyDown(screen.getByRole('tab', { name: 'Home' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Insert' }).getAttribute('aria-selected')).toBe('true');

    await fireEvent.click(screen.getByRole('tab', { name: 'Review' }));
    expect(screen.getByRole('tab', { name: 'Review' }).getAttribute('aria-selected')).toBe('true');
  });

  it('does not show profile-incompatible controls as dead disabled buttons', async () => {
    const { rerender } = render(EditorRibbon, {
      props: {
        editing: true,
        selection: { from: 0, to: 0 },
        profile: 'github',
        onApply: vi.fn(),
        onSave: vi.fn(),
      },
    });

    await rerender({ profile: 'commonmarkStrict' });
    expect(screen.queryByRole('button', { name: 'Underline' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Task' })).toBeNull();

    await fireEvent.click(screen.getByRole('tab', { name: 'Insert' }));
    expect(screen.queryByRole('button', { name: 'Table' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Math' })).toBeNull();
    expect(screen.getByText('This profile uses source editing for extensions.')).toBeTruthy();
  });

  it('exposes source-visible image layout editing for a selected image object', async () => {
    const source = '![Diagram](diagram.png)';
    const onApply = vi.fn();
    render(EditorRibbon, {
      props: {
        editing: true,
        source,
        profile: 'github',
        selection: { from: 0, to: source.length },
        blockSelection: { from: 0, to: source.length },
        selectedBlockKind: 'image',
        selectedBlockAttrs: { alt: 'Diagram', src: 'diagram.png' },
        onApply,
        onSave: vi.fn(),
      },
    });

    await fireEvent.click(screen.getByRole('tab', { name: 'Block' }));
    const width = screen.getByRole('textbox', { name: 'Image width in pixels' });
    await fireEvent.input(width, { target: { value: '640' } });
    await fireEvent.change(screen.getByRole('combobox', { name: 'Image alignment' }), { target: { value: 'center' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Apply layout' }));

    const patch = onApply.mock.calls.at(-1)?.[0] as ((value: string) => { source: string }) | undefined;
    expect(patch?.(source).source).toBe('<img src="diagram.png" alt="Diagram" width="640" align="center" />');
  });

  it('exposes shared-property editing for reference-style images', async () => {
    const source = '![Diagram][diagram]\n\n[diagram]: diagram.png';
    const onApply = vi.fn();
    render(EditorRibbon, {
      props: {
        editing: true,
        source,
        selection: { from: 0, to: '![Diagram][diagram]'.length },
        blockSelection: { from: 0, to: '![Diagram][diagram]'.length },
        selectedBlockKind: 'image',
        selectedBlockAttrs: { alt: 'Diagram', src: 'diagram.png' },
        onApply,
        onSave: vi.fn(),
      },
    });

    await fireEvent.click(screen.getByRole('tab', { name: 'Block' }));
    expect(screen.getByRole('textbox', { name: 'Image alt text' })).toBeTruthy();
    expect(screen.getByText(/shared definition/)).toBeTruthy();

    const width = screen.getByRole('textbox', { name: 'Image width in pixels' });
    await fireEvent.input(width, { target: { value: '640' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Use HTML layout' }));
    const patch = onApply.mock.calls.at(-1)?.[0] as ((value: string) => { source: string }) | undefined;
    expect(patch?.(source).source).toBe('<img src="diagram.png" alt="Diagram" width="640" />\n\n[diagram]: diagram.png');
  });

  it('inserts a validated provider media block from the ribbon dialog', async () => {
    const source = '# Notes\n';
    const onApply = vi.fn();
    render(EditorRibbon, {
      props: {
        editing: true,
        source,
        profile: 'github',
        selection: { from: source.length, to: source.length },
        onApply,
        onSave: vi.fn(),
      },
    });

    await fireEvent.click(screen.getByRole('tab', { name: 'Insert' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Media' }));
    await fireEvent.change(screen.getByRole('combobox', { name: 'Media type' }), { target: { value: 'youtube' } });
    await fireEvent.input(screen.getByRole('textbox', { name: 'Provider video URL' }), {
      target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Insert' }));

    const patch = onApply.mock.calls.at(-1)?.[0] as ((value: string) => { source: string }) | undefined;
    expect(patch?.(source).source).toContain('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(patch?.(source).source).toContain('referrerpolicy="strict-origin-when-cross-origin"');
  });
});

describe('EditorRibbon one-shot focus tab', () => {
  it('applies focusTab once, reports consumption, and lets the user switch tabs afterwards', async () => {
    const onFocusTabConsumed = vi.fn();
    const { rerender } = render(EditorRibbon, {
      props: {
        editing: true,
        selection: { from: 0, to: 0 },
        onApply: vi.fn(),
        onSave: vi.fn(),
        focusTab: 'Block',
        onFocusTabConsumed,
      },
    });
    expect(onFocusTabConsumed).toHaveBeenCalledWith('Block');
    expect(screen.getByRole('tab', { name: 'Block' }).getAttribute('aria-selected')).toBe('true');

    await fireEvent.click(screen.getByRole('tab', { name: 'Home' }));
    expect(screen.getByRole('tab', { name: 'Home' }).getAttribute('aria-selected')).toBe('true');
    // Parent resets the one-shot request; the user's tab choice stays.
    await rerender({ focusTab: undefined });
    expect(screen.getByRole('tab', { name: 'Home' }).getAttribute('aria-selected')).toBe('true');
    expect(onFocusTabConsumed).toHaveBeenCalledTimes(1);
  });
});

describe('EditorRibbon on phones', () => {
  beforeEach(() => { layout.kind = 'compact'; });
  afterEach(() => { layout.kind = 'regular'; });

  const baseProps = () => ({
    editing: true,
    source: 'Hello world',
    selection: { from: 0, to: 5 },
    onApply: vi.fn(),
    onSave: vi.fn(),
  });
  const patchOf = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as (value: string) => { source: string };

  it('renders one docked icon bar instead of tabs, group labels and Done', () => {
    const { container } = render(EditorRibbon, { props: baseProps() });

    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(container.querySelector('.ribbon-context, .ribbon-label, .ribbon-tabs')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Done editing' })).toBeNull();
    for (const name of ['Undo', 'Redo', 'Bold', 'Italic', 'Heading level', 'Link', 'Bullets', 'Numbers', 'Quote', 'Inline code', 'Image', 'Table', 'More', 'Save']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    // Icon-only: every button carries an SVG icon, none a text glyph.
    const buttons = [...container.querySelectorAll('.ribbon-phone button')];
    expect(buttons.every((button) => button.querySelector('svg.icon') && !button.querySelector('.format-glyph'))).toBe(true);
  });

  it('applies formatting from the bar and saves', async () => {
    const props = baseProps();
    render(EditorRibbon, { props });

    await fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(patchOf(props.onApply)('Hello world').source).toBe('**Hello** world');
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(props.onSave).toHaveBeenCalledTimes(1);
  });

  it('routes Undo and Redo to the handlers, or to the focused editor as Mod+Z keys', async () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const { unmount } = render(EditorRibbon, { props: { ...baseProps(), onUndo, onRedo } });
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onRedo).toHaveBeenCalledTimes(1);
    unmount();

    const editor = document.createElement('div');
    editor.className = 'cm-content';
    document.body.append(editor);
    const keys: KeyboardEvent[] = [];
    editor.addEventListener('keydown', (event) => keys.push(event));
    render(EditorRibbon, { props: baseProps() });
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(keys.map((event) => [event.key, event.ctrlKey, event.shiftKey])).toEqual([['z', true, false], ['z', true, true]]);
    editor.remove();
  });

  it('keeps every other ribbon command reachable from the More sheet, grouped', async () => {
    const props = { ...baseProps(), onFind: vi.fn(), onIssues: vi.fn(), onToggleSource: vi.fn() };
    render(EditorRibbon, { props });

    await fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const sheet = screen.getByRole('dialog', { name: 'Format and insert' });
    const within = (name: string) => [...sheet.querySelectorAll('button')].some((button) => (button.getAttribute('aria-label') ?? '').startsWith(name));
    for (const name of ['Underline', 'Strikethrough', 'Subscript', 'Superscript', 'Clear inline formatting', 'Task list',
      'Link', 'Image', 'Table', 'Table of contents', 'Code block', 'Horizontal rule', 'Footnote', 'Mermaid', 'Media', 'Math', 'Alert', 'Details',
      'Show / hide source', 'Find in document', 'Open Issues']) {
      expect(within(name), name).toBe(true);
    }
    expect([...sheet.querySelectorAll('h3')].map((heading) => heading.textContent)).toEqual(['Text', 'Insert', 'Layout', 'Block', 'Review']);

    await fireEvent.click([...sheet.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Find in document')!);
    expect(props.onFind).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Format and insert' })).toBeNull();
  });

  it('shows the contextual Block fields in the sheet and applies them', async () => {
    const source = '```ts\nconst x = 1;\n```';
    const props = {
      ...baseProps(),
      source,
      selection: { from: 0, to: source.length },
      blockSelection: { from: 0, to: source.length },
      selectedBlockKind: 'code_block',
      selectedBlockAttrs: { fenced: true, info: 'ts' },
    };
    render(EditorRibbon, { props });
    // Protected blocks disable inline formatting, but the Block group still edits the fence.
    await fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const language = screen.getByRole('textbox', { name: 'Code fence language' }) as HTMLInputElement;
    await fireEvent.input(language, { target: { value: 'rust' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Apply language' }));
    expect(patchOf(props.onApply)(source).source).toBe('```rust\nconst x = 1;\n```');
    expect(screen.queryByRole('dialog', { name: 'Format and insert' })).toBeNull();
  });

  it('picks a paragraph style from a sheet instead of a select', async () => {
    const props = baseProps();
    render(EditorRibbon, { props });

    expect(screen.queryByRole('combobox', { name: 'Heading level' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Heading level' }));
    const sheet = screen.getByRole('dialog', { name: 'Paragraph style' });
    expect([...sheet.querySelectorAll('.edit-style-row')].map((row) => row.textContent?.trim()))
      .toEqual(['Paragraph', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Heading 5', 'Heading 6']);
    await fireEvent.click(screen.getByRole('button', { name: 'Heading 2' }));
    expect(patchOf(props.onApply)('Hello world').source).toBe('## Hello world');
    expect(screen.queryByRole('dialog', { name: 'Paragraph style' })).toBeNull();
  });

  it('opens insert forms as a sheet and inserts a validated link', async () => {
    const props = baseProps();
    render(EditorRibbon, { props });

    await fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const sheet = screen.getByRole('dialog', { name: 'Insert link' });
    expect(sheet.querySelector('form > p:not(.edit-form-error)')).toBeNull();
    await fireEvent.input(screen.getByPlaceholderText('https:// or notes/page.md'), { target: { value: 'javascript:alert(1)' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(screen.getByRole('alert').textContent).toContain('http(s)');
    expect(props.onApply).not.toHaveBeenCalled();

    await fireEvent.input(screen.getByPlaceholderText('https:// or notes/page.md'), { target: { value: 'https://example.com' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    expect(patchOf(props.onApply)('Hello world').source).toBe('[Hello](https://example.com) world');
    expect(screen.queryByRole('dialog', { name: 'Insert link' })).toBeNull();
  });

  it('opens the sheet at the requested group for a one-shot focusTab', () => {
    const onFocusTabConsumed = vi.fn();
    render(EditorRibbon, { props: { ...baseProps(), focusTab: 'Review', onFocusTabConsumed } });
    expect(screen.getByRole('dialog', { name: 'Format and insert' })).toBeTruthy();
    expect(onFocusTabConsumed).toHaveBeenCalledWith('Review');
  });

  it('tints Save only when the caller reports unsaved changes', async () => {
    const { container, rerender } = render(EditorRibbon, { props: { ...baseProps(), dirty: false } });
    expect(container.querySelector('.phone-save.dirty')).toBeNull();
    await rerender({ dirty: true });
    expect(container.querySelector('.phone-save.dirty')).toBeTruthy();
  });
});
