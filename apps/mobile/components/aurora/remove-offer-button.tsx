import React from 'react';
import { View, StyleSheet } from 'react-native';
import { EyeOff } from 'lucide-react-native';
import type { ExcludedOfferKind } from '@/lib/api/client';
import { Button } from './button';

/**
 * "Remove from tracking" in an expanded offer row: a labelled secondary
 * button with the eye-off glyph (wf.css `.oexp .btn`). The row renders it only
 * when the server gave the offer a `stable_key`. Mirrors the web trip
 * detail's RemoveOfferButton.
 */
export function RemoveOfferButton({
  kind,
  offerLabel,
  removing,
  onPress,
}: {
  kind: ExcludedOfferKind;
  /** What the row announces for the offer, so the action names it. */
  offerLabel: string;
  removing: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <View style={styles.row}>
      <Button
        label="Remove from tracking"
        variant="secondary"
        icon={EyeOff}
        testID={`offer-remove-${kind}`}
        accessibilityLabel={`Remove ${offerLabel} from tracking`}
        disabled={removing}
        onPress={onPress}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'flex-start', marginTop: 8 },
});
