/**
 * Keyboard model shared by the radio groups in Settings (theme picker,
 * segmented controls): arrows move and select, Home/End jump to the ends,
 * and focus wraps. Returns the index to move to, or null when the key is not
 * part of the radio-group pattern. In right-to-left layouts the horizontal
 * arrows swap so "next" still points the way the options run.
 */
export function nextRadioIndex(key: string, index: number, count: number, rtl = false): number | null {
  if (count <= 0) return null;
  const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
  const backward = rtl ? 'ArrowRight' : 'ArrowLeft';
  if (key === forward || key === 'ArrowDown') return (index + 1) % count;
  if (key === backward || key === 'ArrowUp') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}
