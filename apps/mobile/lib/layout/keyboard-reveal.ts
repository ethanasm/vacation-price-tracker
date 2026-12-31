/** Room left between a typing box (with its buttons) and the keyboard. */
const GAP = 12;

/**
 * Where to scroll so a box and what belongs to it sit above the keyboard, or
 * null when they already do. Every `top` is measured from the same place. A box
 * taller than the space left stops with its top at the top of the scroll view.
 */
export function revealOffset({
  boxTop,
  boxHeight,
  scrollTop,
  contentTop,
  keyboardTop,
}: {
  boxTop: number;
  boxHeight: number;
  scrollTop: number;
  /** Where the scrolled content starts: above `scrollTop` once scrolled. */
  contentTop: number;
  keyboardTop: number;
}): number | null {
  const lift = Math.min(boxTop + boxHeight + GAP - keyboardTop, boxTop - scrollTop);
  return lift > 0 ? scrollTop - contentTop + lift : null;
}
