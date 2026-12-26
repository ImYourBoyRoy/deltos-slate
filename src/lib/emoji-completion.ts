/** `:tada:` completion. The emoji list is loaded the first time it is needed. */
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { sourceTextIsInsideFence } from './slash';

interface EmojiEntry { name: string; emoji: string; search: string }

let entries: Promise<EmojiEntry[]> | undefined;

function loadEmoji(): Promise<EmojiEntry[]> {
  entries ??= import('gemoji').then(({ gemoji }) => gemoji.flatMap((item) => item.names.map((name) => ({
    name,
    emoji: item.emoji,
    search: `${item.tags.join(' ')} ${item.description}`.toLowerCase(),
  }))));
  return entries;
}

/** Names that start with the query first, then names and tags that contain it. */
export function rankEmoji(all: readonly EmojiEntry[], query: string, limit = 40): EmojiEntry[] {
  const wanted = query.toLowerCase();
  const rank = (entry: EmojiEntry) => {
    if (entry.name === wanted) return 0;
    if (entry.name.startsWith(wanted)) return 1;
    if (entry.name.includes(wanted)) return 2;
    return entry.search.includes(wanted) ? 3 : 4;
  };
  return all.map((entry) => ({ entry, rank: rank(entry) }))
    .filter((item) => item.rank < 4)
    .sort((left, right) => left.rank - right.rank || left.entry.name.length - right.entry.name.length)
    .slice(0, limit)
    .map((item) => item.entry);
}

export async function emojiCompletion(context: CompletionContext): Promise<CompletionResult | null> {
  // `10:30`, `https://` and `std::vec` are not the start of an emoji.
  const match = context.matchBefore(/(?:^|[^\w:/]):[a-z0-9_+-]{2,}$/i);
  if (!match) return null;
  const colon = match.from + match.text.indexOf(':');
  if (sourceTextIsInsideFence(context.state.sliceDoc(0, colon))) return null;
  const all = await loadEmoji();
  if (context.aborted) return null;
  const options = rankEmoji(all, match.text.slice(match.text.indexOf(':') + 1));
  if (!options.length) return null;
  return {
    from: colon,
    filter: false,
    options: options.map((entry) => ({ label: `:${entry.name}:`, displayLabel: `${entry.emoji}  ${entry.name}`, type: 'text' })),
  };
}
