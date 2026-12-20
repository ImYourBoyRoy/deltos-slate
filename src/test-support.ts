/**
 * Narrow an optional or indexed test fixture (`items[0]`, `match[1]`, `find(...)`) and fail the
 * test with a clear message when it is missing, instead of using a non-null assertion.
 */
export function defined<T>(value: T | null | undefined, label = 'value'): T {
  if (value === undefined || value === null) throw new Error(`Expected ${label} to be defined`);
  return value;
}
