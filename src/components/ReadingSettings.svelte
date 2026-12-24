<script lang="ts">
  import { READING_FONTS, READING_LEADINGS, READING_MEASURES, READING_SIZES, READING_SPACINGS, type ReadingFontId } from '../lib/reading-options';
  import { useReadingPrefs } from '../lib/reading-prefs.svelte';
  import { nextRadioIndex } from '../lib/radio-group';
  import SegmentedControl from './SegmentedControl.svelte';

  const prefs = useReadingPrefs();
  let fontGroup: HTMLElement | undefined = $state();

  const sizeIndex = $derived(Math.max(0, READING_SIZES.indexOf(prefs.size)));

  function onFontKeydown(event: KeyboardEvent, index: number): void {
    const rtl = fontGroup ? getComputedStyle(fontGroup).direction === 'rtl' : false;
    const next = nextRadioIndex(event.key, index, READING_FONTS.length, rtl);
    if (next === null) return;
    event.preventDefault();
    const font = READING_FONTS[next];
    if (!font) return;
    prefs.setFont(font.id);
    fontGroup?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  }

  function onSizeInput(event: Event & { currentTarget: HTMLInputElement }): void {
    const size = READING_SIZES[Number(event.currentTarget.value)];
    if (size !== undefined) prefs.setSize(size);
  }
</script>

<div class="reading-settings">
  <div class="pref-block">
    <span class="pref-label" id="reading-font-label">Typeface</span>
    <div class="font-options" role="radiogroup" aria-labelledby="reading-font-label" bind:this={fontGroup}>
      {#each READING_FONTS as font, index (font.id)}
        <button
          type="button"
          role="radio"
          class="font-option"
          aria-checked={prefs.font === font.id}
          aria-posinset={index + 1}
          aria-setsize={READING_FONTS.length}
          tabindex={prefs.font === font.id ? 0 : -1}
          data-font-id={font.id}
          onclick={() => prefs.setFont(font.id as ReadingFontId)}
          onkeydown={(event) => onFontKeydown(event, index)}>
          <span class="font-sample" style:font-family="var({font.cssVar})" aria-hidden="true">Aa</span>
          <span class="font-text"><span class="font-name">{font.label}</span><span class="font-note">{font.note}</span></span>
        </button>
      {/each}
    </div>
  </div>

  <div class="pref-row">
    <label class="pref-label" for="reading-size">Text size<small>Relative to your system text size.</small></label>
    <div class="size-control">
      <span class="size-end size-end-small" aria-hidden="true">A</span>
      <input
        id="reading-size"
        type="range"
        min="0"
        max={READING_SIZES.length - 1}
        step="1"
        value={sizeIndex}
        aria-valuetext="{prefs.size} percent"
        oninput={onSizeInput} />
      <span class="size-end size-end-large" aria-hidden="true">A</span>
      <output class="size-value" for="reading-size">{prefs.size}%</output>
    </div>
  </div>

  <div class="pref-row">
    <span class="pref-label">Line spacing</span>
    <SegmentedControl label="Line spacing" options={READING_LEADINGS} value={prefs.leading} onChange={(value) => prefs.setLeading(value)} />
  </div>
  <div class="pref-row">
    <span class="pref-label">Paragraph spacing</span>
    <SegmentedControl label="Paragraph spacing" options={READING_SPACINGS} value={prefs.spacing} onChange={(value) => prefs.setSpacing(value)} />
  </div>
  <div class="pref-row">
    <span class="pref-label">Column width<small>Narrower columns are easier to follow.</small></span>
    <SegmentedControl label="Column width" options={READING_MEASURES} value={prefs.measure} onChange={(value) => prefs.setMeasure(value)} />
  </div>
  <div class="pref-row">
    <label class="pref-label" for="reading-justify">Justify text<small>Even right edge with automatic hyphenation.</small></label>
    <input id="reading-justify" class="pref-check" type="checkbox" checked={prefs.justify} onchange={(event) => prefs.setJustify(event.currentTarget.checked)} />
  </div>

  <div class="reading-preview" role="group" aria-label="Preview of your reading settings">
    <div class="reading-preview-page">
      <h4>A quiet place to read</h4>
      <p>Good reading settings disappear. The text sits at a comfortable size, the lines are short enough to follow, and the space between paragraphs lets each thought finish before the next begins.</p>
      <p>Change a setting above and this page updates at once.</p>
    </div>
  </div>

  <div class="pref-actions">
    <button type="button" class="secondary-button" disabled={prefs.isDefault} onclick={() => prefs.reset()}>Reset reading settings</button>
  </div>
</div>
