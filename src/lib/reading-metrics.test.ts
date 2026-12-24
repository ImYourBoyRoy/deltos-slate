import { describe, expect, it } from 'vitest';
import { formatMinutesLeft, formatProgress, formatReadingTime, readingMetrics, readingMetricsSteps } from './reading-metrics';

const words = (count: number) => Array.from({ length: count }, (_unused, index) => `word${index}`).join(' ');

describe('reading metrics', () => {
  it('estimates prose at about 230 words per minute and never reports zero minutes for content', () => {
    expect(readingMetrics(words(460)).minutes).toBe(2);
    expect(readingMetrics('Hello there').minutes).toBe(1);
    expect(readingMetrics('')).toMatchObject({ words: 0, minutes: 0 });
    expect(readingMetrics('   \n\n').minutes).toBe(0);
  });

  it('counts Han, Kana and Hangul by character, not as one giant word', () => {
    const metrics = readingMetrics('これは日本語の文章です。'.repeat(40) + ' ' + '한국어 문장'.repeat(20));
    expect(metrics.words).toBe(0);
    expect(metrics.cjkCharacters).toBeGreaterThan(400);
    expect(metrics.minutes).toBeGreaterThanOrEqual(1);
    const mixed = readingMetrics(`Hello 世界 and more`);
    expect(mixed.words).toBe(3);
    expect(mixed.cjkCharacters).toBe(2);
  });

  it('reads code slower than prose and excludes link targets, html and front matter', () => {
    const code = '```js\n' + words(90) + '\n```\n';
    const metrics = readingMetrics(code);
    expect(metrics.words).toBe(0);
    expect(metrics.codeWords).toBe(90);
    expect(metrics.minutes).toBe(1);
    const links = readingMetrics('---\ntitle: hidden words in front matter\n---\n[label](https://example.com/very/long/path) <span class="x">text</span> https://bare.example/url');
    expect(links.words).toBe(2); // "label" and "text"
  });

  it('adds a moment per image and handles unterminated fences', () => {
    expect(readingMetrics('![a](x.png) ![b](y.png)').images).toBe(2);
    expect(readingMetrics('text\n\n```\nunterminated ' + words(10)).codeWords).toBe(11);
  });

  it('formats durations, remaining time and progress', () => {
    expect(formatReadingTime(0)).toBe('');
    expect(formatReadingTime(6)).toBe('6 min read');
    expect(formatReadingTime(65)).toBe('1 h 5 min read');
    expect(formatReadingTime(120)).toBe('2 h read');
    expect(formatMinutesLeft(10, 0.5)).toBe('5 min left');
    expect(formatMinutesLeft(1, 0.5)).toBe('');
    expect(formatMinutesLeft(10, 0)).toBe('');
    expect(formatMinutesLeft(10, 0.99)).toBe('');
    expect(formatProgress(0.426)).toBe('43%');
    expect(formatProgress(7)).toBe('100%');
  });
});

describe('readingMetricsSteps on large sources', () => {
  const block = 'Alpha beta gamma delta.\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAn ![image](x.png) and a [link](https://example.com) here.\n\n';
  const per = readingMetrics(block);

  it('counts a multi-segment document like the sum of its parts, keeping code fences whole', () => {
    const copies = 2500;
    const big = block.repeat(copies);
    expect(big.length).toBeGreaterThan(200_000);
    const total = readingMetrics(big);
    expect(total.words).toBe(per.words * copies);
    expect(total.codeWords).toBe(per.codeWords * copies);
    expect(total.images).toBe(per.images * copies);
  });

  it('yields between segments so a large source is never one task', () => {
    const steps = readingMetricsSteps(block.repeat(2500));
    let yields = 0;
    for (let next = steps.next(); !next.done; next = steps.next()) yields += 1;
    expect(yields).toBeGreaterThan(3);
  });
});
