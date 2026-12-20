import { describe, expect, it } from 'vitest';
import { documentMetrics } from './document-metrics';

/** The previous iterator-based implementation, kept as the oracle. */
function referenceMetrics(source: string) {
  let lines = 1;
  let characters = 0;
  let previousWasCarriageReturn = false;
  for (const character of source) {
    characters += 1;
    if (character === '\r') {
      lines += 1;
      previousWasCarriageReturn = true;
    } else if (character === '\n') {
      if (!previousWasCarriageReturn) lines += 1;
      previousWasCarriageReturn = false;
    } else {
      previousWasCarriageReturn = false;
    }
  }
  return { lines, characters };
}

describe('documentMetrics', () => {
  it('keeps the empty document at one line', () => {
    expect(documentMetrics('')).toEqual({ lines: 1, characters: 0 });
  });

  it('counts Unicode code points and all newline styles', () => {
    expect(documentMetrics('A😀\r\nB\rC\n')).toEqual({ lines: 4, characters: 8 });
  });

  it('counts lone surrogates as one character each', () => {
    expect(documentMetrics('\ud83d')).toEqual({ lines: 1, characters: 1 });
    expect(documentMetrics('\ude00x')).toEqual({ lines: 1, characters: 2 });
    expect(documentMetrics('\ud83d😀')).toEqual({ lines: 1, characters: 2 });
  });

  it('matches the code-point reference on mixed content', () => {
    const samples = [
      'plain',
      'a\nb\r\nc\rd\n\n',
      '\r\r\n\n\r',
      '😀😀\r\n😀',
      'x'.repeat(5000) + '\r\n' + '日本語'.repeat(100),
      '\n',
      '\r',
      '\r\n',
    ];
    for (const sample of samples) expect(documentMetrics(sample)).toEqual(referenceMetrics(sample));
  });
});
