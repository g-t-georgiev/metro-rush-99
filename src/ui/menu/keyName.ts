/** A key as a player knows it: `KeyM` is M, `ShiftLeft` is Shift. */
export function keyName(code: string): string {
  return code
    .replace(/^(Key|Digit|Arrow)/, '')
    .replace(/^(Shift|Control|Alt)(Left|Right)$/, (_all, key: string, side: string) => `${side} ${key}`);
}
