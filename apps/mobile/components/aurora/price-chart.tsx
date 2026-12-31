import React from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import Svg, { Path, Line, Circle, Rect } from 'react-native-svg';
import { useTheme } from '@/lib/theme';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import type { components } from '@/lib/api/types';
import {
  PROVIDER_META,
  fittedDomain,
  fittedTicks,
  routeBand,
  routeHistoryPoints,
  mergeRouteHistory,
  type ChartPoint,
  type ChartView,
} from '@/lib/aurora';
import { dayNumber, dayPositions, lowestPoint, withAlertPrice } from '@/lib/chart-scale';
import { markerLabelPlacement, purchaseMarkerIndex, withPurchaseSlots } from '@/lib/purchases';

type RouteInsights = components['schemas']['RouteInsights'];

/** Half the widest dot on the line, with its outline. */
const DOT_ROOM = 8;

/** A bought side marked on the chart at its purchase day ("Flights bought · $512"). */
export interface PurchaseMarker {
  kind: 'flight' | 'hotel';
  /** YYYY-MM-DD purchase date. */
  day: string;
  label: string;
}

/** Display label for a provider marker ("fast_flights" → "Fast Flights"). */
function providerLabel(provider: string): string {
  const meta = PROVIDER_META[provider];
  if (meta) return meta.label;
  return provider
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Price-history chart (Wayfinding: flat lines, no area wash). Series:
 *
 * - Total view (hotel-tracking trips): the Total line alone, in ink.
 * - Flight view (and flights-only trips): dashed muted "Flight (min)", the
 *   selected flight in ink, Google's route history (dotted muted) and its
 *   typical-range band (soft).
 * - Hotel view: dashed muted "Hotel (min)" and the selected hotel in ink.
 *
 * A leg with nothing selected draws its minimum as the solid ink line.
 *
 * The y-axis fits the plotted prices (clean rounded ticks), and a compact
 * legend names each visible series, the lowest price and the alert price. Days
 * sit at their true distance on the x-axis; across days with no check the line
 * breaks and a thin dotted link stands in. Day labels are thinned to what the
 * width fits without crowding. Press-and-drag scrubbing snaps to the nearest data
 * point and shows a crosshair + popup with each visible series' exact price
 * (mirroring the web chart's hover tooltip). Hand-rolled with
 * react-native-svg (no chart lib dependency).
 *
 * `view` picks the plotted series like the web Total | Flight | Hotel switch.
 * 'total' (default) is the layout above. 'flight' and 'hotel' plot only that
 * leg's cheapest + selected lines;
 * a flights-only trip (`showHotel` false) is always the flight layout. The
 * Flight view also draws Google's typical-range band and its pre-tracking
 * route history (dotted) from `routeInsights`.
 *
 * `markers` draws a dashed vertical line where a side was bought, labelled
 * inside the plot. A purchase date with no check gets its own empty x slot
 * (see `withPurchaseSlots`), so the line sits on the real date. The bought
 * side itself is not plotted: its prices are gone from the history.
 */
export function PriceChart({
  points: trackedPoints,
  nowLabel,
  showHotel = true,
  view = 'total',
  routeInsights = null,
  selectedFlightLabel,
  hotelLabel = 'Cheapest hotel',
  markers = [],
  alert = null,
  height = 160,
}: {
  points: ChartPoint[];
  /** Null while there is no price now: no badge. */
  nowLabel: string | null;
  showHotel?: boolean;
  view?: ChartView;
  routeInsights?: RouteInsights | null;
  selectedFlightLabel?: string | null;
  /** The picked hotel's name, or that it is each day's cheapest. */
  hotelLabel?: string;
  markers?: PurchaseMarker[];
  /** The price the alert waits for, when it watches this view's side. */
  alert?: number | null;
  height?: number;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const labelScale = Math.min(Math.max(useWindowDimensions().fontScale, 1), MAX_TEXT_SCALE.chart);
  const [w, setW] = React.useState(0);
  const [activeIdx, setActiveIdx] = React.useState<number | null>(null);
  const [tipW, setTipW] = React.useState(0);

  // 'total' = today's layout; 'flight' also covers flights-only trips; 'hotel'
  // plots the hotel leg alone.
  const mode: 'total' | 'flight' | 'hotel' =
    view === 'hotel' ? 'hotel' : view === 'flight' || !showHotel ? 'flight' : 'total';

  // Google's pre-tracking route history and typical range: Flight view only.
  const firstTrackedDay = trackedPoints.map((p) => p.day ?? p.nowDay).find((day) => day !== undefined) ?? null;
  const routePoints =
    view === 'flight' ? routeHistoryPoints(routeInsights, firstTrackedDay) : [];
  const band = view === 'flight' ? routeBand(routeInsights) : null;
  const merged = routePoints.length > 0 ? mergeRouteHistory(trackedPoints, routePoints) : trackedPoints;
  const points = withPurchaseSlots(merged, markers.map((m) => m.day));
  // Merged Google-only rows and purchase slots carry placeholder zeros for the
  // tracked series.
  const isTracked = (p: ChartPoint) => p.routeHistory === undefined && !p.empty;

  // The Total view draws the total only (no leg or pick lines).
  const hasSelectedFlight =
    mode === 'flight' && points.some((p) => isTracked(p) && p.selectedFlight !== undefined);

  // Every view fits its own prices: from $0, a $240 drop on a $15,000 trip is a flat line.
  const fitted = withAlertPrice(
    fittedDomain(
      points,
      mode === 'total'
        ? ['total']
        : mode === 'flight'
          ? ['minFlight', 'selectedFlight', 'routeHistory']
          : ['hotel'],
      band,
    ) ?? [0, 1000],
    alert,
  );
  const ticks = fittedTicks(fitted);
  const [yLo, yMax] = fitted;
  const showAlert = alert !== null && alert >= yLo && alert <= yMax;

  // Top room for the Now badge, which sits above the plot.
  const pad = { l: Math.round((yMax >= 10_000 ? 44 : 34) * labelScale), r: 8, t: 34, b: Math.round(18 * labelScale) };
  // The first day starts clear of the price labels: its dot is wider than the line.
  const plotL = pad.l + DOT_ROOM;
  const innerW = Math.max(w - plotL - pad.r, 1);
  const innerH = height - pad.t - pad.b;
  const pointDays = points.map((p) => p.day ?? p.nowDay);
  const positions = dayPositions(pointDays);
  const x = (i: number) => plotL + innerW * positions[i];
  const y = (v: number) =>
    pad.t + innerH * (1 - (Math.min(Math.max(v, yLo), yMax) - yLo) / Math.max(yMax - yLo, 1));

  const valuesOf = (value: (p: ChartPoint) => number | undefined) =>
    points.flatMap((p, i) => {
      const v = value(p);
      return v === undefined ? [] : [{ v, i }];
    });
  /** Whether days without a check lie between two points. */
  const isGap = (from: number, to: number): boolean => {
    const [a, b] = [pointDays[from], pointDays[to]];
    return a !== undefined && b !== undefined && dayNumber(b) - dayNumber(a) > 1;
  };
  const linePath = (value: (p: ChartPoint) => number | undefined, breakAtGaps = false): string =>
    valuesOf(value)
      .map((d, k, all) => {
        const starts = k === 0 || (breakAtGaps && isGap(all[k - 1].i, d.i));
        return `${starts ? 'M' : 'L'} ${x(d.i)} ${y(d.v)}`;
      })
      .join(' ');
  /** The dotted links across days without a check. */
  const gapPath = (value: (p: ChartPoint) => number | undefined): string =>
    valuesOf(value)
      .flatMap((d, k, all) => {
        const prev = all[k - 1];
        return prev && isGap(prev.i, d.i) ? [`M ${x(prev.i)} ${y(prev.v)} L ${x(d.i)} ${y(d.v)}`] : [];
      })
      .join(' ');

  // Nothing selected on a single-leg layout: the hero line IS the leg's
  // minimum, so a separate dashed min line would just overdraw the same values.
  const soloMinLine = mode === 'hotel' || (mode === 'flight' && !hasSelectedFlight);

  // The hero series carries the day dots and the "current" dot: Total in the
  // total layout, the cheapest flight in the Flight view (as on web, where the
  // provider markers ride that line), the selected hotel (falling back to the
  // cheapest) in the Hotel view. Merged Google-only rows have no hero value.
  // Ink when it is the solid line, muted when it rides the dashed minimum.
  const heroColor = mode === 'flight' && !soloMinLine ? c.muted : c.ink;
  const heroValue = (p: ChartPoint): number | undefined => {
    if (!isTracked(p)) return undefined;
    if (mode === 'total') return p.total;
    return mode === 'flight' ? p.minFlight : p.hotel;
  };
  const heroLine = linePath(heroValue, true);
  // The solid ink line: the total, or the side's pick (else its cheapest).
  const plottedValue = (p: ChartPoint): number | undefined => {
    if (!isTracked(p)) return undefined;
    if (mode === 'total') return p.total;
    if (mode === 'flight') return hasSelectedFlight ? p.selectedFlight : p.minFlight;
    return p.hotel;
  };
  const gaps = gapPath(plottedValue);
  const lowest = lowestPoint(points.map((p, i) => ({ p, i })), ({ p }) => plottedValue(p));
  const minFlightLine =
    mode !== 'flight' || soloMinLine ? '' : linePath((p) => (isTracked(p) ? p.minFlight : undefined), true);
  const selectedFlightLine = hasSelectedFlight ? linePath((p) => p.selectedFlight, true) : '';
  // Google's route history ends where tracking starts and is NOT joined to the
  // tracked line: the two providers' cheapest fares can differ, and a joined
  // segment would draw that difference as a fake jump.
  const routeLine = routePoints.length > 0 ? linePath((p) => p.routeHistory) : '';

  const last = points[points.length - 1];
  // Today's place, held while its price is looked up.
  const awaitsToday = last?.empty === true && last.day === undefined;

  const placedMarkers = markers.flatMap((m) => {
    const index = purchaseMarkerIndex(points, m.day);
    return index === null
      ? []
      : [{ ...m, index, color: c.ink }];
  });

  // One entry per visible series: drives the legend, the scrub popup rows,
  // and the snapped markers.
  type SeriesDef = {
    label: string;
    color: string;
    dashed: boolean;
    dotted?: boolean;
    valueOf: (p: ChartPoint) => number | undefined;
  };
  const series: SeriesDef[] = [
    ...(mode === 'total'
      ? [
          {
            label: 'Total',
            color: c.ink,
            dashed: false,
            valueOf: (p: ChartPoint) => (isTracked(p) ? p.total : undefined),
          },
        ]
      : []),
    ...(mode === 'flight'
      ? [
          {
            label: soloMinLine && selectedFlightLabel ? selectedFlightLabel : 'Flight (min)',
            color: soloMinLine ? c.ink : c.muted,
            dashed: !soloMinLine,
            valueOf: (p: ChartPoint) => (isTracked(p) ? p.minFlight : undefined),
          },
        ]
      : []),
    ...(routeLine
      ? [
          {
            label: 'Route history (Google)',
            color: c.muted,
            dashed: false,
            dotted: true,
            valueOf: (p: ChartPoint) => p.routeHistory,
          },
        ]
      : []),
    ...(hasSelectedFlight
      ? [
          {
            label: selectedFlightLabel || 'Selected flight',
            color: c.ink,
            dashed: false,
            valueOf: (p: ChartPoint) => p.selectedFlight,
          },
        ]
      : []),
    ...(mode === 'hotel'
      ? [
          {
            label: hotelLabel,
            color: c.ink,
            dashed: false,
            valueOf: (p: ChartPoint) => (isTracked(p) ? p.hotel : undefined),
          },
        ]
      : []),
  ];

  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(hi, lo));

  // Day labels, thinned (keeping both ends) to those that have room. The end
  // labels are clamped inside the chart, which shifts them toward the middle.
  const X_LABEL_W = Math.round(60 * labelScale);
  const labelCenter = (i: number) => clamp(x(i) - X_LABEL_W / 2, 0, w - X_LABEL_W) + X_LABEL_W / 2;
  const labelGap = Math.max(X_LABEL_W * 0.8, innerW / 8);
  const xLabelIdx = points.reduce<number[]>((kept, _, i) => {
    const lastIdx = points.length - 1;
    if (i === 0) return [0];
    // Both ends keep their label; one between needs room on either side.
    if (i === lastIdx) return kept.length === 1 && labelCenter(i) - labelCenter(0) < X_LABEL_W * 0.67 ? [i] : [...kept, i];
    const clear = labelCenter(i) - labelCenter(kept[kept.length - 1]) >= labelGap;
    return clear && labelCenter(lastIdx) - labelCenter(i) >= X_LABEL_W * 0.67 ? [...kept, i] : kept;
  }, []);
  const indexAt = (locationX: number): number =>
    positions.reduce(
      (best, _, i) => (Math.abs(x(i) - locationX) <= Math.abs(x(best) - locationX) ? i : best),
      0,
    );
  const scrubTo = (locationX: number) => setActiveIdx(indexAt(locationX));
  const active = activeIdx === null ? undefined : points[activeIdx];

  // Gesture-direction tracking so a vertical swipe that starts on the chart
  // still scrolls the page (on Android the chart lives inside the trip
  // screen's ScrollView): a hold or horizontal drag keeps the scrub, but a
  // termination request — the ScrollView trying to take over — is granted
  // once the movement is clearly vertical.
  const gesture = React.useRef({ x: 0, y: 0, dx: 0, dy: 0 });
  const isVerticalSwipe = () =>
    Math.abs(gesture.current.dy) > 8 && Math.abs(gesture.current.dy) > Math.abs(gesture.current.dx);

  return (
    <View>
      <View
        style={{ height }}
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
        // Press-and-drag scrubbing: claim the touch and snap to the nearest
        // point; yield to the ScrollView only on a vertical swipe.
        onStartShouldSetResponder={() => w > 0 && points.length > 0}
        onMoveShouldSetResponder={() => w > 0 && points.length > 0}
        onResponderTerminationRequest={isVerticalSwipe}
        onResponderGrant={(e) => {
          gesture.current = { x: e.nativeEvent.pageX ?? 0, y: e.nativeEvent.pageY ?? 0, dx: 0, dy: 0 };
          scrubTo(e.nativeEvent.locationX);
        }}
        onResponderMove={(e) => {
          gesture.current.dx = (e.nativeEvent.pageX ?? 0) - gesture.current.x;
          gesture.current.dy = (e.nativeEvent.pageY ?? 0) - gesture.current.y;
          scrubTo(e.nativeEvent.locationX);
        }}
        onResponderRelease={() => setActiveIdx(null)}
        onResponderTerminate={() => setActiveIdx(null)}
      >
        {w > 0 ? (
          <Svg width={w} height={height}>
            {ticks.map((g) => (
              <Line
                key={g}
                x1={pad.l}
                x2={w - pad.r}
                y1={y(g)}
                y2={y(g)}
                stroke={c.line}
                strokeWidth={1.5}
              />
            ))}
            {/* Google's typical fare range for the route (Flight view only). */}
            {band ? (
              <Rect
                x={pad.l}
                y={y(band.high)}
                width={innerW + DOT_ROOM}
                height={Math.max(y(band.low) - y(band.high), 0)}
                fill={c.soft}
                fillOpacity={0.7}
              />
            ) : null}
            {showAlert && alert !== null ? (
              <Line
                testID="chart-alert-line"
                x1={pad.l}
                x2={w - pad.r}
                y1={y(alert)}
                y2={y(alert)}
                stroke={c.blue}
                strokeWidth={2}
                strokeDasharray="6 4"
              />
            ) : null}
            {placedMarkers.map((m) => (
              <Line
                key={`marker-${m.kind}`}
                testID={`chart-marker-${m.kind}`}
                x1={x(m.index)}
                x2={x(m.index)}
                y1={pad.t}
                y2={pad.t + innerH}
                stroke={m.color}
                strokeWidth={2}
                strokeDasharray="4 4"
              />
            ))}
            {awaitsToday ? (
              <Line
                testID="chart-checking"
                x1={x(points.length - 1)}
                x2={x(points.length - 1)}
                y1={pad.t}
                y2={pad.t + innerH}
                stroke={c.muted}
                strokeWidth={2}
                strokeDasharray="2 5"
              />
            ) : null}
            {routeLine ? (
              <Path
                d={routeLine}
                stroke={c.muted}
                strokeWidth={2}
                strokeDasharray="1 4"
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {minFlightLine ? (
              <Path
                d={minFlightLine}
                stroke={c.muted}
                strokeWidth={2}
                strokeDasharray="5 4"
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {gaps ? (
              <Path testID="chart-gaps" d={gaps} stroke={c.muted} strokeWidth={2} strokeDasharray="2 5" fill="none" />
            ) : null}
            {mode === 'total' && heroLine ? (
              <Path d={heroLine} stroke={c.ink} strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" fill="none" />
            ) : null}
            {selectedFlightLine ? (
              <Path
                d={selectedFlightLine}
                stroke={c.ink}
                strokeWidth={3}
                strokeLinejoin="round"
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {soloMinLine && heroLine ? (
              <Path d={heroLine} stroke={heroColor} strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" fill="none" />
            ) : null}
            {/* A plain dot per tracked day on the hero line; the scrub popup
                names the day's provider. The last day gets the "current" dot. */}
            {points.slice(0, -1).map((p, i) => {
              const hv = heroValue(p);
              return hv !== undefined ? (
                <Circle key={`day-${i}`} cx={x(i)} cy={y(hv)} r={3} fill={heroColor} stroke={c.surface} strokeWidth={1.5} />
              ) : null;
            })}
            {last && heroValue(last) !== undefined ? (
              <Circle
                cx={x(points.length - 1)}
                cy={y(heroValue(last) as number)}
                r={5}
                fill={heroColor}
                stroke={c.surface}
                strokeWidth={2}
              />
            ) : null}
            {lowest ? (
              <Circle
                testID="chart-lowest"
                cx={x(lowest.point.i)}
                cy={y(lowest.value)}
                r={6}
                fill={c.surface}
                stroke={c.ink}
                strokeWidth={3}
              />
            ) : null}
            {activeIdx !== null && active ? (
              <>
                <Line
                  x1={x(activeIdx)}
                  x2={x(activeIdx)}
                  y1={pad.t}
                  y2={pad.t + innerH}
                  stroke={c.muted}
                  strokeWidth={1.5}
                  strokeDasharray="3 3"
                />
                {series.map((s) => {
                  const v = s.valueOf(active);
                  return v === undefined ? null : (
                    <Circle
                      key={s.label}
                      cx={x(activeIdx)}
                      cy={y(v)}
                      r={4}
                      fill={s.color}
                      stroke={c.surface}
                      strokeWidth={1.5}
                    />
                  );
                })}
              </>
            ) : null}
          </Svg>
        ) : null}
        {/* Y tick labels (skip the $0 baseline; it reads from the axis itself). */}
        {w > 0
          ? ticks
              .filter((t) => t > 0)
              .map((t) => (
                <Text
                  key={t}
                  maxFontSizeMultiplier={MAX_TEXT_SCALE.chart}
                  style={[
                    styles.tickLabel,
                    { color: c.muted, fontFamily: tokens.font[700], top: y(t) - 7 * labelScale },
                  ]}
                >
                  {`$${t.toLocaleString('en-US')}`}
                </Text>
              ))
          : null}
        {/* X day labels, one per (thinned) data point, centered under it. */}
        {w > 0
          ? xLabelIdx.map((i) => (
              <Text
                key={i}
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_TEXT_SCALE.chart}
                style={[
                  styles.xLabel,
                  {
                    color: c.muted,
                    fontFamily: tokens.font[700],
                    width: X_LABEL_W,
                    left: clamp(x(i) - X_LABEL_W / 2, 0, w - X_LABEL_W),
                  },
                ]}
              >
                {points[i].label}
              </Text>
            ))
          : null}
        {/* Marker labels sit at the foot of the plot, clear of the Now badge
            (see markerLabelPlacement). */}
        {w > 0
          ? placedMarkers.map((m, k) => (
              <Text
                key={`marker-label-${m.kind}`}
                testID={`chart-marker-label-${m.kind}`}
                numberOfLines={1}
                maxFontSizeMultiplier={MAX_TEXT_SCALE.chart}
                style={[
                  styles.markerLabel,
                  markerLabelPlacement(x(m.index), w, k, pad.b, labelScale),
                  {
                    color: m.color,
                    backgroundColor: c.surface,
                    fontFamily: tokens.font[700],
                  },
                ]}
              >
                {m.label}
              </Text>
            ))
          : null}
        {w > 0 && awaitsToday ? (
          <Text
            maxFontSizeMultiplier={MAX_TEXT_SCALE.chart}
            style={[
              styles.markerLabel,
              markerLabelPlacement(x(points.length - 1), w, placedMarkers.length, pad.b, labelScale),
              { color: c.muted, backgroundColor: c.surface, fontFamily: tokens.font[700] },
            ]}
          >
            Checking
          </Text>
        ) : null}
        {activeIdx === null && nowLabel !== null ? (
          <View style={[styles.nowBadge, { backgroundColor: c.ink, borderRadius: tokens.radius.control }]}>
            <Text
              maxFontSizeMultiplier={MAX_TEXT_SCALE.chart}
              style={{ color: c.surface, fontFamily: tokens.font[800], fontSize: 13 }}
            >
              {nowLabel}
            </Text>
          </View>
        ) : null}
        {activeIdx !== null && active ? (
          <View
            pointerEvents="none"
            onLayout={(e) => setTipW(e.nativeEvent.layout.width)}
            style={[
              styles.tooltip,
              {
                backgroundColor: c.surface,
                borderColor: c.ink,
                borderRadius: tokens.radius.control,
                left: clamp(x(activeIdx) - tipW / 2, 4, w - tipW - 4),
                opacity: tipW > 0 ? 1 : 0,
              },
            ]}
          >
            <Text style={[styles.tooltipDay, { color: c.muted, fontFamily: tokens.font[700] }]}>
              {active.provider ? `${active.label} · via ${providerLabel(active.provider)}` : active.label}
            </Text>
            {series.map((s) => {
              const v = s.valueOf(active);
              return v === undefined ? null : (
                <View key={s.label} style={styles.tooltipRow}>
                  <View style={[styles.tooltipDot, { backgroundColor: s.color }]} />
                  <Text
                    numberOfLines={1}
                    style={[styles.tooltipLabel, { color: c.ink, fontFamily: tokens.font[600] }]}
                  >
                    {s.label}
                  </Text>
                  <Text style={[styles.tooltipPrice, { color: c.ink, fontFamily: tokens.font[800] }]}>
                    {`$${Math.round(v).toLocaleString('en-US')}`}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : null}
      </View>
      <View style={styles.legendRow}>
        {series.map((item) => (
          <View key={item.label} style={styles.legendItem}>
            {item.dotted ? (
              <View style={styles.legendKeyDashed}>
                {[0, 1, 2].map((k) => (
                  <View key={k} style={[styles.legendDot, { backgroundColor: item.color }]} />
                ))}
              </View>
            ) : item.dashed ? (
              <View style={styles.legendKeyDashed}>
                <View style={[styles.legendDash, { backgroundColor: item.color }]} />
                <View style={[styles.legendDash, { backgroundColor: item.color }]} />
              </View>
            ) : (
              <View style={[styles.legendKey, { backgroundColor: item.color }]} />
            )}
            <Text
              numberOfLines={1}
              style={[styles.legendLabel, { color: c.muted, fontFamily: tokens.font[600] }]}
            >
              {item.label}
            </Text>
          </View>
        ))}
        {lowest ? (
          <View style={styles.legendItem}>
            <View style={[styles.legendLowest, { borderColor: c.ink }]} />
            <Text style={[styles.legendLabel, { color: c.muted, fontFamily: tokens.font[600] }]}>
              {`Lowest $${Math.round(lowest.value).toLocaleString('en-US')}, ${lowest.point.p.label === 'Now' ? 'now' : lowest.point.p.label}`}
            </Text>
          </View>
        ) : null}
        {alert !== null ? (
          <View style={styles.legendItem}>
            <View style={styles.legendKeyDashed}>
              <View style={[styles.legendDash, { backgroundColor: c.blue }]} />
              <View style={[styles.legendDash, { backgroundColor: c.blue }]} />
            </View>
            <Text style={[styles.legendLabel, { color: c.muted, fontFamily: tokens.font[600] }]}>
              {`Alert below $${Math.round(alert).toLocaleString('en-US')}`}
            </Text>
          </View>
        ) : null}
        {band ? (
          <View style={styles.legendItem}>
            <View style={[styles.legendBand, { backgroundColor: c.soft }]} />
            <Text
              numberOfLines={1}
              style={[styles.legendLabel, { color: c.muted, fontFamily: tokens.font[600] }]}
            >
              Route typical range
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  nowBadge: { position: 'absolute', top: 0, right: 0, paddingHorizontal: 10, paddingVertical: 4 },
  tickLabel: { position: 'absolute', left: 0, fontSize: 10 },
  xLabel: { position: 'absolute', bottom: 0, fontSize: 11, textAlign: 'center' },
  tooltip: {
    position: 'absolute',
    top: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 2,
    gap: 2,
    maxWidth: 220,
  },
  tooltipDay: { fontSize: 12 },
  tooltipRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  tooltipDot: { width: 6, height: 6, borderRadius: 3 },
  tooltipLabel: { fontSize: 12, flexShrink: 1 },
  tooltipPrice: { fontSize: 13 },
  legendRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6, marginTop: 10 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  legendKey: { width: 20, height: 3 },
  legendKeyDashed: { width: 20, height: 2, flexDirection: 'row', justifyContent: 'space-between' },
  legendDash: { width: 8, height: 2 },
  legendLowest: { width: 13, height: 13, borderWidth: 3, borderRadius: 7 },
  legendDot: { width: 3, height: 3, borderRadius: 1.5 },
  markerLabel: { position: 'absolute', fontSize: 11, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 4, overflow: 'hidden' },
  legendBand: { width: 20, height: 10 },
  legendLabel: { fontSize: 13, flexShrink: 1 },
});
