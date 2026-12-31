import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { Star } from '@/lib/icons';
import { HotelPhoto } from './hotel-photo';
import { RemoveOfferButton } from './remove-offer-button';
import { CheapestTag, DetailsCue, OfferRadio, PickTag, useOfferFrame } from './offer-row-parts';
import { useLargeText } from '@/lib/layout/text-size';
import { useTheme, formatUsd } from '@/lib/theme';
import { hotelPerNight, parsePrice, type HotelOffer } from '@/lib/aurora';

/**
 * A hotel offer row (wf.css `.orow`). Collapsed: radio, bed pictogram, name
 * (wraps, never pushes the price off), star row, descriptor,
 * `$X /night · $Y total`, the stay total and nights at the right. A tap picks
 * the hotel, which is saved; Details opens the row without picking it. Expanded: an address /
 * cancellation line and "Remove from tracking" when the offer can be removed.
 */
export function HotelRow({
  offer,
  nights,
  picked,
  cheapest,
  picking = false,
  expanded,
  onPick,
  onToggleDetails,
  onRemove,
  removing = false,
}: {
  offer: HotelOffer;
  nights: number;
  /** The hotel the user picked. */
  picked: boolean;
  cheapest: boolean;
  /** A pick is being saved. */
  picking?: boolean;
  expanded: boolean;
  onPick: () => void;
  onToggleDetails: () => void;
  /** Remove this offer from the trip's tracking; shown in the expanded detail. */
  onRemove?: () => void;
  /** A removal is in flight: the remove action is disabled. */
  removing?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const largeText = useLargeText();
  const frame = useOfferFrame(picked);
  // The offer's price is the whole stay; the nightly figure is derived from it.
  const total = parsePrice(offer.price) ?? 0;
  const perNight = hotelPerNight(total, nights);
  const stars = Math.max(0, Math.min(5, Math.round(offer.rating ?? 0)));
  const small = [styles.small, { color: c.muted, fontFamily: tokens.font[500] }];

  return (
    <View style={frame}>
      <Pressable
        testID={`hotel-option-${offer.id}`}
        accessibilityRole="button"
        accessibilityLabel={`${offer.name}, ${offer.price == null ? 'no price' : formatUsd(total)}${cheapest && !picked ? ', cheapest' : ''}`}
        accessibilityState={{ selected: picked, disabled: picking }}
        disabled={picking}
        onPress={picked ? undefined : onPick}
        style={styles.header}
      >
        <OfferRadio selected={picked} />
        <View style={styles.body}>
          <View style={[styles.top, largeText ? styles.stack : null]}>
            <HotelPhoto uri={null} />
            <View style={largeText ? styles.namesFull : styles.names}>
              <Text style={[styles.name, { color: c.ink, fontFamily: tokens.font[800] }]}>{offer.name}</Text>
              <View style={styles.tags}>
                <View style={styles.starRow} accessibilityLabel={`${stars} stars`}>
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Star
                      key={i}
                      size={12}
                      color={i < stars ? c.ink : c.soft}
                      fill={i < stars ? c.ink : 'none'}
                      strokeWidth={1.5}
                    />
                  ))}
                </View>
                {picked ? <PickTag /> : cheapest ? <CheapestTag /> : null}
              </View>
            </View>
            <View style={largeText ? null : styles.amount}>
              <Text style={[styles.price, { color: c.ink, fontFamily: tokens.font[900] }]}>{formatUsd(total)}</Text>
              <Text style={[styles.nights, { color: c.ink, fontFamily: tokens.font[600] }]}>
                {`${nights} night${nights === 1 ? '' : 's'}`}
              </Text>
            </View>
          </View>
          {offer.description ? (
            <Text numberOfLines={largeText ? undefined : 1} style={small}>
              {offer.description}
            </Text>
          ) : null}
          <Text style={small}>{`${formatUsd(perNight)} /night · ${formatUsd(total)} total`}</Text>
        </View>
      </Pressable>
      <Pressable
        testID={`hotel-details-${offer.id}`}
        accessibilityRole="button"
        accessibilityLabel={`${expanded ? 'Hide' : 'Details'}: ${offer.name}`}
        accessibilityState={{ expanded }}
        onPress={onToggleDetails}
        hitSlop={8}
        style={styles.cue}
      >
        <DetailsCue expanded={expanded} />
      </Pressable>

      {expanded ? (
        <View testID={`hotel-detail-${offer.id}`} style={[styles.detail, { borderTopColor: c.bg }]}>
          {offer.address ? <Text style={[small, { color: c.ink }]}>{offer.address}</Text> : null}
          <Text style={small}>{offer.description ?? 'Free cancellation up to 24h before check-in.'}</Text>
          {offer.stable_key && onRemove ? (
            <RemoveOfferButton kind="hotel" offerLabel={offer.name} removing={removing} onPress={onRemove} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  // Under the text, past the radio.
  cue: { marginLeft: 34, alignSelf: 'flex-start' },
  body: { flex: 1, minWidth: 0, gap: 2 },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 4 },
  // Side by side, large text breaks inside words: each part goes under the last.
  stack: { flexDirection: 'column', gap: 6 },
  namesFull: { alignSelf: 'stretch', gap: 4 },
  names: { flex: 1, minWidth: 0, gap: 4 },
  name: { fontSize: 15, lineHeight: 20 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  starRow: { flexDirection: 'row', gap: 2 },
  amount: { alignItems: 'flex-end' },
  price: { fontSize: 19 },
  nights: { fontSize: 13 },
  small: { fontSize: 13.5, lineHeight: 19 },
  detail: { borderTopWidth: 2, paddingTop: 8, paddingBottom: 12, gap: 6 },
});
