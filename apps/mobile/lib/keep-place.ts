/** An option's card and where it sits in its list. */
export interface PlacedOption {
  key: string;
  top: number;
  bottom: number;
}

/**
 * The option to keep on screen when a list is laid out again, as when a tablet is
 * turned: the saved pick while it is in view, else the first one that is. Null
 * with none in view.
 */
export function optionToKeep(
  options: readonly PlacedOption[],
  view: { top: number; bottom: number },
  pickedKey: string | null,
): string | null {
  const seen = options.filter((option) => option.bottom > view.top && option.top < view.bottom);
  return (seen.find((option) => option.key === pickedKey) ?? seen[0])?.key ?? null;
}
