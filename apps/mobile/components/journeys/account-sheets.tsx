import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Action } from '@/components/compare/parts';
import { usePushRegistration } from '@/components/push-registration';
import { Note, Save } from '@/components/trip-detail/sheets';
import { useApiClient } from '@/lib/api/provider';
import { clearDraft } from '@/lib/clear-draft';
import { store } from '@/lib/store';

export const LEAVE_TITLES = { switch: 'Change accounts?', leave: 'Sign out?' } as const;

/** Asks before signing out, to leave or to use another account. Web twin: leave-sheet.tsx. */
export function Leave({ locked, onClose }: { locked: boolean; onClose: () => void }): React.JSX.Element {
  const api = useApiClient();
  const { signOut } = usePushRegistration();
  const [leaving, setLeaving] = React.useState(false);
  const leave = async () => {
    setLeaving(true);
    // A locked account can't reach its drafts. The form on this phone goes with the session.
    if (!locked) await clearDraft(api.drafts);
    await signOut();
  };
  return (
    <View>
      <Note>
        {`${locked ? 'Anything you started filling in here' : 'Any unfinished draft'} will be cleared. Saved trips stay with this account, and this phone stops getting its alerts.`}
      </Note>
      <View style={styles.choices}>
        <Save label={leaving ? 'Signing out…' : 'Continue'} testID="leave-continue" disabled={leaving} onPress={() => void leave()} />
        <Action quiet label="Stay signed in" disabled={leaving} onPress={onClose} />
      </View>
    </View>
  );
}

/** What a restore that opened nothing says. */
export type RestoreProblem = 'failed' | 'none' | 'unpaid';
export const RESTORE_TITLES: Record<RestoreProblem, string> = {
  failed: 'Couldn’t verify purchases',
  none: 'No purchases found',
  unpaid: 'Payment not through yet',
};
const RESTORE_WORDS: Record<RestoreProblem, string> = {
  failed: store
    ? 'Check that you’re signed into the Apple Account used to subscribe. A restore never starts a new purchase.'
    : 'The store didn’t answer. Try again in a moment. Checking never starts a new purchase.',
  none: 'Try the account used for the original purchase or contact support.',
  unpaid: 'Your last payment still hasn’t gone through. Fix it where you subscribed, then check again.',
};

export function RestoreResult({
  problem,
  busy,
  onRetry,
  onSwitch,
  onClose,
}: {
  problem: RestoreProblem;
  busy: boolean;
  onRetry: () => void;
  onSwitch: () => void;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <View testID="restore-result">
      <Note>{RESTORE_WORDS[problem]}</Note>
      <View style={styles.choices}>
        {problem === 'none' ? (
          <Save label="Switch account" testID="restore-switch" onPress={onSwitch} />
        ) : (
          <Save label={busy ? 'Checking…' : 'Try again'} testID="restore-retry" disabled={busy} onPress={onRetry} />
        )}
        <Action quiet label={problem === 'none' ? 'Done' : 'Cancel'} onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ choices: { gap: 10 } });
