import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { emojiCompletion } from './emoji-completion';

const complete = (doc: string) => emojiCompletion(new CompletionContext(EditorState.create({ doc }), doc.length, false));

describe('emoji completion', () => {
  it('offers names first and finds emoji by meaning', async () => {
    const result = await complete('Done :tad');
    expect(result?.options[0]?.label).toBe(':tada:');
    expect(result?.from).toBe(5);
    expect((await complete(':ship'))?.options.map((option) => option.label)).toContain(':rocket:');
  });

  it('stays quiet in times, URLs, paths and code', async () => {
    for (const doc of ['at 10:30', 'https://ex', 'std::vec', '```js\n:tad', ':t']) expect(await complete(doc), doc).toBeNull();
  });
});
