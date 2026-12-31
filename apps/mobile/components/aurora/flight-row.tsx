import React from 'react';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { StatusChip } from './status-chip';
import { AirlineChip, AirlineChipPair } from './airline-chip';
import { RemoveOfferButton } from './remove-offer-button';
import { DetailsCue, OfferRadio, PickTag, useOfferFrame } from './offer-row-parts';
import { useLargeText } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';
import {
  airlineChip,
  offerStopsBadge,
  layoverLabel,
  multiCarrierSubtitle,
  flightSummaryLine,
  returnSummaryLine,
  displayLegs,
  durationLabel,
  formatMoneyString,
  clockLabel,
  segmentMetaLabel,
  type FlightOffer,
  type FlightSegment,
} from '@/lib/aurora';

/** Unique carrier codes across every segment of every leg (for the multi-carrier pair). */
function carrierCodes(segs: FlightSegment[]): string[] {
  return [...new Set(segs.map((s) => (s.carrier_code ?? '').toUpperCase()).filter(Boolean))];
}

const CARRIER_NAMES: Record<string, string> = { AS: 'Alaska', UA: 'United', DL: 'Delta' };
function carrierName(code: string): string {
  return CARRIER_NAMES[code.toUpperCase()] ?? code.toUpperCase();
}

function minutesBetween(aIso?: string | null, bIso?: string | null): number {
  if (!aIso || !bIso) return 0;
  const a = Date.parse(aIso);
  const b = Date.parse(bIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(Math.round((b - a) / 60000), 0);
}

/**
 * A flight offer row (wf.css `.orow`). Collapsed: radio, airline chip, name,
 * stops, "Your pick" tag, price, the summary lines and a Details cue; the
 * whole collapsed row is one press target (select + expand, press again to
 * collapse). Expanded: per-leg detail, then "Remove from tracking" when the
 * offer can be removed.
 */
export function FlightRow({
  offer,
  nights: _nights,
  selected,
  expanded,
  onPress,
  onRemove,
  removing = false,
}: {
  offer: FlightOffer;
  nights: number;
  selected: boolean;
  expanded: boolean;
  onPress: () => void;
  /** Remove this offer from the trip's tracking; shown in the expanded detail. */
  onRemove?: () => void;
  /** A removal is in flight: the remove action is disabled. */
  removing?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const largeText = useLargeText();
  const frame = useOfferFrame(selected);
  const legs = displayLegs(offer);
  // Carrier codes span every leg so a return-only codeshare still reads as multi-carrier.
  const codes = carrierCodes(legs.flatMap((l) => l.segments));
  const multiCarrier = codes.length > 1;
  const badge = offerStopsBadge(offer);
  const price = formatMoneyString(offer.price);
  const returnLine = returnSummaryLine(offer);
  const rowLabel = `${offer.airline_name ?? ''} ${price}`.trim();
  const small = [styles.small, { color: c.muted, fontFamily: tokens.font[500] }];
  const returnText = returnLine
    ? `Return · ${returnLine}`
    : // Round-trip price without an itemized return leg (e.g. Google Flights
      // lists departing options at the round-trip total): say the return is
      // included instead of silently showing outbound only.
      offer.round_trip_total
      ? 'Return · included in price'
      : null;

  return (
    <View style={frame}>
      <Pressable
        testID={`flight-option-${offer.id}`}
        accessibilityRole="button"
        accessibilityLabel={rowLabel}
        accessibilityState={{ selected, expanded }}
        onPress={onPress}
        style={styles.header}
      >
        <OfferRadio selected={selected} />
        <View style={styles.body}>
          <View style={[styles.top, largeText ? styles.stack : null]}>
            {multiCarrier ? <AirlineChipPair codes={codes as [string, string]} /> : <AirlineChip code={offer.airline_code} />}
            <View style={largeText ? styles.namesFull : styles.names}>
              <Text style={[styles.name, { color: c.ink, fontFamily: tokens.font[800] }]}>
                {offer.airline_name ?? airlineChip(offer.airline_code).label}
              </Text>
              <View style={styles.tags}>
                <Text
                  style={[
                    styles.stops,
                    { color: badge.tone === 'nonstop' ? c.go : c.hold, fontFamily: tokens.font[800] },
                  ]}
                >
                  {badge.label}
                </Text>
                {selected ? <PickTag /> : null}
              </View>
            </View>
            <Text style={[styles.price, { color: c.ink, fontFamily: tokens.font[900] }]}>{price}</Text>
          </View>
          <Text style={small}>{flightSummaryLine(offer)}</Text>
          {returnText ? <Text style={small}>{returnText}</Text> : null}
          <DetailsCue expanded={expanded} />
        </View>
      </Pressable>

      {expanded ? (
        <View testID={`flight-detail-${offer.id}`} style={[styles.detail, { borderTopColor: c.bg }]}>
          {legs.map((leg, legIdx) => {
            const total = durationLabel(leg.totalMinutes);
            return (
              <View key={`leg-${legIdx}`} testID={`flight-itinerary-${offer.id}-${legIdx}`} style={styles.leg}>
                <View style={styles.headingRow}>
                  <Text style={[styles.heading, { color: c.ink, fontFamily: tokens.font[800] }]}>{leg.label}</Text>
                  {total ? (
                    <Text style={[styles.heading, { color: c.muted, fontFamily: tokens.font[500] }]}>
                      {`${total} total`}
                    </Text>
                  ) : null}
                </View>
                {leg.segments.map((seg, i) => {
                  const next = leg.segments[i + 1];
                  const layMin = next ? minutesBetween(seg.arrival_time, next.departure_time) : 0;
                  return (
                    <View key={`${seg.carrier_code}-${seg.flight_number}-${i}`}>
                      <View style={styles.segment}>
                        <AirlineChip code={seg.carrier_code} size={28} />
                        <Text style={[styles.segTimes, { color: c.ink, fontFamily: tokens.font[700] }]}>
                          {`${clockLabel(seg.departure_time)} ${seg.departure_airport ?? ''} → ${clockLabel(seg.arrival_time)} ${seg.arrival_airport ?? ''}`}
                        </Text>
                        <Text style={[styles.segMeta, { color: c.muted, fontFamily: tokens.font[500] }]}>
                          {segmentMetaLabel(seg)}
                        </Text>
                      </View>
                      {next ? (
                        <View style={styles.layover}>
                          <StatusChip
                            kind="learn"
                            label={layoverLabel(layMin, seg.arrival_airport ?? '', seg.arrival_airport ?? '')}
                          />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            );
          })}
          {offer.round_trip_total && !legs.some((l) => l.label === 'RETURN') ? (
            <View testID={`flight-return-included-${offer.id}`} style={styles.leg}>
              <Text style={[styles.heading, { color: c.ink, fontFamily: tokens.font[800] }]}>RETURN</Text>
              <Text style={small}>
                Included in the round-trip price — this source doesn&apos;t itemize return flight details.
              </Text>
            </View>
          ) : null}
          {offer.round_trip_total && legs.some((l) => l.label === 'RETURN') ? (
            <Text testID={`flight-return-qualifier-${offer.id}`} style={small}>
              Same-airline return option — Google prices this trip as a round-trip total.
            </Text>
          ) : null}
          {multiCarrier ? (
            <Text style={small}>
              {`${multiCarrierSubtitle(codes.map(carrierName)) ?? ''} — segments of this itinerary are flown by different airlines.`}
            </Text>
          ) : null}
          {offer.stable_key && onRemove ? (
            <RemoveOfferButton kind="flight" offerLabel={rowLabel} removing={removing} onPress={onRemove} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 4 },
  // Side by side, large text breaks inside words: each part goes under the last.
  stack: { flexDirection: 'column', gap: 6 },
  namesFull: { alignSelf: 'stretch', gap: 4 },
  names: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontSize: 15, lineHeight: 20 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  stops: { fontSize: 12.5 },
  price: { fontSize: 19 },
  small: { fontSize: 13.5, lineHeight: 19 },
  detail: { borderTopWidth: 2, paddingTop: 6, paddingBottom: 12, gap: 6 },
  leg: { gap: 4, marginTop: 6 },
  headingRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  heading: { fontSize: 13.5 },
  segment: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 3 },
  segTimes: { flex: 1, minWidth: 0, fontSize: 13.5 },
  segMeta: { fontSize: 13, textAlign: 'right' },
  layover: { paddingLeft: 38, paddingVertical: 2 },
});
