import { Appearance } from 'react-native';
import { useSyncExternalStore } from 'react';
import { textStorage } from './form-store';

export type Look = 'light' | 'dark' | 'auto';
export const LOOKS: Record<Look, string> = { light: 'Light', dark: 'Dark', auto: 'Automatic' };

const KEY = 'vpt.appearance';
let look: Look = 'auto';
const listeners = new Set<() => void>();

function apply(next: Look): void {
  look = next;
  // The browser build can't be told.
  Appearance.setColorScheme?.(next);
  for (const tell of listeners) tell();
}

/** Puts back the look chosen on this phone. Without one it follows the phone's own. */
export async function restoreLook(): Promise<void> {
  const kept = await textStorage.read(KEY).catch(() => null);
  if (kept === 'light' || kept === 'dark') apply(kept);
}

export function setLook(next: Look): void {
  apply(next);
  // One that can't be kept lasts until the app closes.
  (next === 'auto' ? textStorage.remove(KEY) : textStorage.write(KEY, next)).catch(() => undefined);
}

export function useLook(): Look {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => look,
    () => look,
  );
}
