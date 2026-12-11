import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { EyeOff } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import type { ExcludedOfferKind } from '@/lib/api/client';

/**
 * Quiet "Remove from tracking" text action in an expanded offer row. The row
 * renders it only when the server gave the offer a `stable_key`. Mirrors the
 * web trip detail's RemoveOfferButton.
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
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View style={styles.row}>
      <Pressable
        testID={`offer-remove-${kind}`}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${offerLabel} from tracking`}
        accessibilityState={{ disabled: removing }}
        disabled={removing}
        onPress={onPress}
        hitSlop={6}
        style={({ pressed }) => [
          styles.button,
          { borderRadius: tokens.radius.pill },
          pressed ? { backgroundColor: c.surface } : null,
          removing ? styles.disabled : null,
        ]}
      >
        <EyeOff size={14} color={c.textBodyAlt} strokeWidth={2} />
        <Text style={[styles.label, { color: c.textBodyAlt, fontFamily: tokens.font[600] }]}>
          Remove from tracking
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 2 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 4 },
  label: { fontSize: 12 },
  disabled: { opacity: 0.5 },
});
