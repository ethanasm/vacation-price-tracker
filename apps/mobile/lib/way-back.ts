/**
 * For a trip that began as a Pinpoints route: the map it was saved on, so its page can lead back there. Kept on this
 * phone until someone signs out, and never sent anywhere. Twin of apps/web/src/lib/way-back.ts; the storage is handed in.
 *
 * It is kept by id, and an id is only ever opened by its own account: a draft's is its trip's once it is tracked, and
 * a comparison hands its own on to the week that is tracked from it.
 */
import { wayBack } from './pinpoints';
import type { TextStorage } from './trip-form-store';

const KEY = 'vpt.way-back';
/** More trips than an account may track, so only ones long gone lose theirs. */
const MOST = 20;

/** Secure storage may refuse more than 2,048 bytes. An address is plain ASCII, so characters are bytes. */
const ROOM = 2000;

/** Newest last. */
type Kept = [id: string, back: string][];

export interface WayBackStore {
  from(id: string): Promise<string | null>;
  keep(id: string, back: string): Promise<void>;
  /** What `to` was made from `from` leads back to the same map. */
  pass(from: string | null | undefined, to: string): Promise<void>;
  forget(): Promise<void>;
}

export function createWayBackStore(storage: TextStorage): WayBackStore {
  /** One at a time and in order, so no change is made to a list that another one is changing. */
  let last: Promise<unknown> = Promise.resolve();
  /** What this phone couldn't store. It lives as long as the app is open. */
  let unstored: string | null = null;
  const next = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = last.then(run);
    last = mine.catch(() => undefined);
    return mine;
  };
  const read = async (): Promise<Kept> => {
    try {
      const kept: unknown = JSON.parse(unstored ?? (await storage.read(KEY)) ?? '[]');
      return Array.isArray(kept) ? kept.filter((one): one is Kept[number] => Array.isArray(one)) : [];
    } catch {
      return [];
    }
  };
  const find = async (id: string) => wayBack((await read()).find(([kept]) => kept === id)?.[1]) ?? null;
  const add = async (id: string, back: string) => {
    const kept = [...(await read()).filter(([other]) => other !== id), [id, back]].slice(-MOST);
    while (kept.length > 1 && JSON.stringify(kept).length > ROOM) kept.shift();
    const text = JSON.stringify(kept);
    try {
      await storage.write(KEY, text);
      unstored = null;
    } catch {
      unstored = text;
    }
  };
  return {
    from: (id) => next(() => find(id)),
    keep: (id, back) => next(() => add(id, back)),
    pass: (from, to) =>
      next(async () => {
        const back = from && from !== to ? await find(from) : null;
        if (back) await add(to, back);
      }),
    forget: () =>
      next(async () => {
        unstored = null;
        await storage.remove(KEY).catch(() => undefined);
      }),
  };
}
