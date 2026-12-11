import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { EyeOff, Hotel, Plane } from 'lucide-react-native';
import { AuroraCard } from '@/components/aurora';
import { useTheme } from '@/lib/theme';
import type { ExcludedOffer } from '@/lib/api/client';
import type { RemovedOfferGroup } from '@/lib/removed-offers';

const GROUP_ICON = { flight: Plane, hotel: Hotel } as const;

/**
 * Flight combinations and hotels removed from a trip's tracking, each with a
 * Restore button: the edit screen's twin of web's RemovedOffersSection.
 * Restoring takes effect immediately; it is not part of the form's Save. The
 * caller owns the request (`onRestore`) and passes `restoringId` while one is
 * in flight, which disables every Restore.
 */
export function RemovedOffersSection({
  groups,
  restoringId,
  onRestore,
}: {
  /** From `removedOfferGroups(trip.excluded_offers ?? [], restoredIds)`. */
  groups: RemovedOfferGroup[];
  restoringId: string | null;
  onRestore: (offer: ExcludedOffer) => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;

  return (
    <AuroraCard style={styles.card} testID="removed-offers-section">
      <View style={styles.titleRow}>
        <EyeOff size={18} color={c.primary} strokeWidth={2} />
        <Text accessibilityRole="header" style={[styles.title, { color: c.textStrong, fontFamily: tokens.font[700] }]}>
          Removed from tracking
        </Text>
      </View>

      {groups.length === 0 ? (
        <Text style={[styles.empty, { color: c.textBodyAlt, fontFamily: tokens.font[500] }]}>
          Nothing removed. Remove a flight or hotel from its row on the trip page.
        </Text>
      ) : (
        groups.map(({ kind, title, offers }) => {
          const Icon = GROUP_ICON[kind];
          return (
            <View key={kind} style={styles.group}>
              <View style={styles.groupTitleRow}>
                <Icon size={14} color={c.textFaint} strokeWidth={2} />
                <Text style={[styles.groupTitle, { color: c.textBodyAlt, fontFamily: tokens.font[600] }]}>
                  {title}
                </Text>
              </View>
              {offers.map((offer, i) => (
                <View
                  key={offer.id}
                  style={[
                    styles.row,
                    i < offers.length - 1 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.hairline } : null,
                  ]}
                >
                  <Text numberOfLines={1} style={[styles.label, { color: c.textStrong, fontFamily: tokens.font[500] }]}>
                    {offer.label}
                  </Text>
                  <Pressable
                    testID={`removed-offer-restore-${offer.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Restore ${offer.label}`}
                    accessibilityState={{ disabled: restoringId !== null }}
                    disabled={restoringId !== null}
                    onPress={() => onRestore(offer)}
                    hitSlop={6}
                    style={[
                      styles.restore,
                      { borderColor: c.hairlineAlt, borderRadius: tokens.radius.pill },
                      restoringId !== null ? styles.disabled : null,
                    ]}
                  >
                    <Text style={[styles.restoreLabel, { color: c.primary, fontFamily: tokens.font[600] }]}>Restore</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          );
        })
      )}
    </AuroraCard>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 14, gap: 14 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { fontSize: 16 },
  empty: { fontSize: 14 },
  group: { gap: 4 },
  groupTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
  groupTitle: { fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 8 },
  label: { flex: 1, fontSize: 14 },
  restore: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4 },
  restoreLabel: { fontSize: 12 },
  disabled: { opacity: 0.5 },
});
