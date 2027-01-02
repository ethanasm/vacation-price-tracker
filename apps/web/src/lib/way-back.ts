/**
 * For a trip that began as a Pinpoints route: the map it was saved on, so its page can lead back there. Kept in this
 * browser until someone signs out, and never sent anywhere. The mobile app has its own (apps/mobile/lib/way-back.ts).
 *
 * It is kept by id, and an id is only ever opened by its own account: a draft's is its trip's once it is tracked, and
 * a comparison hands its own on to the week that is tracked from it.
 */
import { wayBack } from "./pinpoints";

const KEY = "vpt:way-back";
/** More trips than an account may track, so only ones long gone lose theirs. */
const MOST = 20;

/** Newest last. */
type Kept = [id: string, back: string][];

/** What couldn't be stored, because storage is blocked or full. It lives as long as the page. */
let unstored: string | null = null;

function read(): Kept {
  try {
    const kept: unknown = JSON.parse(unstored ?? localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((one): one is Kept[number] => Array.isArray(one)) : [];
  } catch {
    return [];
  }
}

export const wayBackFrom = (id: string): string | null => wayBack(read().find(([kept]) => kept === id)?.[1]) ?? null;

export function keepWayBack(id: string, back: string): void {
  const text = JSON.stringify([...read().filter(([kept]) => kept !== id), [id, back]].slice(-MOST));
  try {
    localStorage.setItem(KEY, text);
    unstored = null;
  } catch {
    unstored = text;
  }
}

/** What `to` was made from `from` leads back to the same map. */
export function passWayBack(from: string | null | undefined, to: string): void {
  const back = from && from !== to ? wayBackFrom(from) : null;
  if (back) keepWayBack(to, back);
}

export function forgetWaysBack(): void {
  unstored = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage is blocked, so nothing was kept in it.
  }
}
