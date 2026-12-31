import React from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { Hotel, Plane, Undo2 } from '@/lib/icons';
import { AuroraCard } from './aurora-card';
import { Button } from './button';
import { useLargeText } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';
import type { ExcludedOffer } from '@/lib/api/client';
import type { RemovedOfferGroup } from '@/lib/removed-offers';

const GROUP_ICON = { flight: Plane, hotel: Hotel } as const;

/**
 * Flight combinations and hotels removed from a trip's tracking, each with a
 * Restore button: the edit screen's twin of web's RemovedOffersSection.
 * Restoring takes effect immediately; it is not part of the form's Save. The
 * caller owns the request (`onRestore`) and passes `restoringId` while one is
 * in flight, which disables every Restore. Wayfinding look (wf.css `.rm`): a
 * panel with a section title, rows split by 2px page-colour rules, the offer
 * label in 700 beside a labelled outline "Restore" button.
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
  const largeText = useLargeText();
  const c = tokens.color;

  return (
    <AuroraCard style={styles.card} testID="removed-offers-section">
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: c.ink, fontFamily: tokens.font[tokens.type.sectionTitle.weight] }]}
      >
        Removed from tracking
      </Text>

      {groups.length === 0 ? (
        <Text style={[styles.empty, { color: c.muted, fontFamily: tokens.font[500] }]}>
          Nothing removed. Remove a flight or hotel from its row on the trip page.
        </Text>
      ) : (
        groups.map(({ kind, title, offers }) => {
          const Icon = GROUP_ICON[kind];
          return (
            <View key={kind} style={styles.group}>
              <View style={styles.groupTitleRow}>
                <Icon size={16} color={c.muted} strokeWidth={2.5} />
                <Text style={[styles.groupTitle, { color: c.muted, fontFamily: tokens.font[700] }]}>{title}</Text>
              </View>
              {offers.map((offer, i) => (
                <View
                  key={offer.id}
                  style={[styles.row, largeText ? styles.stack : null, i > 0 ? { borderTopWidth: 2, borderTopColor: c.bg } : null]}
                >
                  <Text
                    numberOfLines={largeText ? undefined : 2}
                    style={[styles.label, largeText ? null : styles.fill, { color: c.ink, fontFamily: tokens.font[700] }]}
                  >
                    {offer.label}
                  </Text>
                  <Button
                    label="Restore"
                    variant="secondary"
                    icon={Undo2}
                    testID={`removed-offer-restore-${offer.id}`}
                    accessibilityLabel={`Restore ${offer.label}`}
                    disabled={restoringId !== null}
                    onPress={() => onRestore(offer)}
                  />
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
  title: { fontSize: 18 },
  empty: { fontSize: 14.5 },
  group: { gap: 4 },
  groupTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  groupTitle: { fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 8 },
  // Beside large text the button would leave the label no room.
  stack: { flexDirection: 'column', alignItems: 'stretch' },
  fill: { flex: 1, minWidth: 0 },
  label: { fontSize: 15 },
});
