/**
 * Notes that the session in secure storage was signed out, in case erasing it fails:
 * the next start must not open it. It is kept in the iPhone's own settings, so a
 * keychain that fails can't take the note with it. Android has no such place without a
 * new library, so there the note lasts only until the app closes.
 */
import { Platform, Settings } from 'react-native';

const KEY = 'vptSignedOut';

export function noteSignedOut(signedOut: boolean): void {
  if (Platform.OS === 'ios') Settings.set({ [KEY]: signedOut ? 1 : 0 });
}

export function wasSignedOut(): boolean {
  return Platform.OS === 'ios' && Boolean(Settings.get(KEY));
}
