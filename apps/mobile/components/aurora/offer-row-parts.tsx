import React from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { ChevronDown, ChevronUp } from '@/lib/icons';
import { useTheme } from '@/lib/theme';

/**
 * Shared bits of the trip detail offer rows (wf.css `.orow`): the radio ring,
 * the "Your pick" tag, the Details / Hide affordance, and the row frame
 * colours. Selection draws an ink border; the radio fills to a thick ink ring.
 */
export function OfferRadio({ selected }: { selected: boolean }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View
      style={[
        styles.radio,
        selected ? { borderWidth: 7, borderColor: c.ink } : { borderWidth: 2, borderColor: c.muted },
      ]}
    />
  );
}

export function PickTag(): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: tokens.color.sign, borderRadius: tokens.radius.tag }]}>
      <Text style={{ color: tokens.color.signInk, fontFamily: tokens.font[800], fontSize: 12.5 }}>Your pick</Text>
    </View>
  );
}

export function CheapestTag(): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View style={[styles.tag, { borderWidth: 2, borderColor: tokens.color.line, borderRadius: tokens.radius.tag }]}>
      <Text style={{ color: tokens.color.ink, fontFamily: tokens.font[800], fontSize: 12.5 }}>Cheapest</Text>
    </View>
  );
}

/** "Details" / "Hide" with a chevron: part of the row's press target, not its own button. */
export function DetailsCue({ expanded }: { expanded: boolean }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <View style={styles.cue}>
      <Text style={{ color: c.ink, fontFamily: tokens.font[700], fontSize: 15 }}>{expanded ? 'Hide' : 'Details'}</Text>
      <Chevron size={18} color={c.ink} strokeWidth={2.5} />
    </View>
  );
}

/** Row frame: surface, 2px line border, ink border when picked. */
export function useOfferFrame(selected: boolean) {
  const { tokens } = useTheme();
  const c = tokens.color;
  return [
    styles.frame,
    { backgroundColor: c.surface, borderColor: selected ? c.ink : c.line, borderRadius: tokens.radius.chip },
  ];
}

const styles = StyleSheet.create({
  radio: { width: 22, height: 22, borderRadius: 11, marginTop: 9 },
  tag: { paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
  cue: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, alignSelf: 'flex-start' },
  frame: { borderWidth: 2, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 2 },
});
