import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, {
  Path,
  Line,
  Circle,
  Rect,
  Defs,
  LinearGradient as SvgGradient,
  Stop,
} from 'react-native-svg';
import { useTheme } from '@/lib/theme';
import type { components } from '@/lib/api/types';
import {
  PROVIDER_META,
  yAxisTicks,
  fittedDomain,
  fittedTicks,
  routeBand,
  routeHistoryPoints,
  mergeRouteHistory,
  type ChartPoint,
  type ChartView,
} from '@/lib/aurora';
import { purchaseMarkerIndex, withPurchaseSlots } from '@/lib/purchases';

type RouteInsights = components['schemas']['RouteInsights'];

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
 * Price-history chart, mirroring the web trip-detail chart's series:
 *
 * - hotel-tracking trips: violet Total line+area, dashed cyan "Flight (min)",
 *   solid cyan selected flight, dashed pink "Hotel (min)", solid pink selected
 *   hotel;
 * - flights-only trips: dashed cyan "Flight (min)" + solid cyan selected
 *   flight (with the area wash under the selected line) — no Total/Hotel
 *   series, which would only duplicate or flatline at $0.
 *
 * The y-axis scales to the plotted data (clean rounded ticks) instead of the
 * old fixed $0–$1000 window, and a compact legend names each visible series.
 * The x-axis labels every data point's day, thinned evenly to what the width
 * fits without crowding. Press-and-drag scrubbing snaps to the nearest data
 * point and shows a crosshair + popup with each visible series' exact price
 * (mirroring the web chart's hover tooltip). Hand-rolled with
 * react-native-svg (no chart lib dependency).
 *
 * `view` picks the plotted series like the web Total | Flight | Hotel switch.
 * 'total' (default) is the layout above. 'flight' and 'hotel' plot only that
 * leg's cheapest + selected lines on a y-axis fitted to them (no $0 baseline);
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
  selectedHotelLabel,
  markers = [],
  height = 160,
}: {
  points: ChartPoint[];
  nowLabel: string;
  showHotel?: boolean;
  view?: ChartView;
  routeInsights?: RouteInsights | null;
  selectedFlightLabel?: string | null;
  selectedHotelLabel?: string | null;
  markers?: PurchaseMarker[];
  height?: number;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const [w, setW] = React.useState(0);
  const [activeIdx, setActiveIdx] = React.useState<number | null>(null);
  const [tipW, setTipW] = React.useState(0);

  // 'total' = today's layout; 'flight' also covers flights-only trips; 'hotel'
  // plots the hotel leg alone.
  const mode: 'total' | 'flight' | 'hotel' =
    view === 'hotel' ? 'hotel' : view === 'flight' || !showHotel ? 'flight' : 'total';

  // Google's pre-tracking route history and typical range: Flight view only.
  const firstTrackedDay = trackedPoints.find((p) => p.day !== undefined)?.day ?? null;
  const routePoints =
    view === 'flight' ? routeHistoryPoints(routeInsights, firstTrackedDay) : [];
  const band = view === 'flight' ? routeBand(routeInsights) : null;
  const merged = routePoints.length > 0 ? mergeRouteHistory(trackedPoints, routePoints) : trackedPoints;
  const points = withPurchaseSlots(merged, markers.map((m) => m.day));
  // Merged Google-only rows and purchase slots carry placeholder zeros for the
  // tracked series.
  const isTracked = (p: ChartPoint) => p.routeHistory === undefined && !p.empty;

  const hasSelectedFlight =
    mode !== 'hotel' && points.some((p) => isTracked(p) && p.selectedFlight !== undefined);
  const hasSelectedHotel =
    mode !== 'flight' && showHotel && points.some((p) => p.selectedHotel !== undefined);

  const plottedValues = points.filter(isTracked).flatMap((p) => [
    ...(mode === 'total' ? [p.total, p.hotel] : []),
    ...(mode === 'hotel' ? [p.hotel] : []),
    ...(mode !== 'hotel' ? [p.minFlight] : []),
    ...(hasSelectedFlight && p.selectedFlight !== undefined ? [p.selectedFlight] : []),
    ...(hasSelectedHotel && p.selectedHotel !== undefined ? [p.selectedHotel] : []),
  ]);
  // The Total view keeps the $0-based scale; Flight/Hotel fit their own series.
  const fitted =
    view === 'total'
      ? undefined
      : fittedDomain(
          points,
          mode === 'flight'
            ? ['minFlight', 'selectedFlight', 'routeHistory']
            : ['hotel', 'selectedHotel'],
          band,
        );
  const ticks = fitted ? fittedTicks(fitted) : yAxisTicks(Math.max(...plottedValues, 0));
  const yLo = fitted ? fitted[0] : 0;
  const yMax = fitted ? fitted[1] : ticks[ticks.length - 1];

  const pad = { l: 34, r: 8, t: 12, b: 18 };
  const innerW = Math.max(w - pad.l - pad.r, 1);
  const innerH = height - pad.t - pad.b;
  const n = Math.max(points.length - 1, 1);
  const x = (i: number) => pad.l + (innerW * i) / n;
  const y = (v: number) =>
    pad.t + innerH * (1 - (Math.min(Math.max(v, yLo), yMax) - yLo) / Math.max(yMax - yLo, 1));

  const linePath = (value: (p: ChartPoint) => number | undefined): string =>
    points
      .map((p, i) => ({ v: value(p), i }))
      .filter((d): d is { v: number; i: number } => d.v !== undefined)
      .map((d, idx) => `${idx === 0 ? 'M' : 'L'} ${x(d.i)} ${y(d.v)}`)
      .join(' ');

  // The hero series carries the gradient area and the "current" dot: Total in
  // the total layout, the cheapest flight in the Flight view (as on web, where
  // the provider markers ride that line), the selected hotel (falling back to
  // the cheapest) in the Hotel view. Merged Google-only rows have no hero value.
  const heroColor = mode === 'total' ? c.primary : mode === 'flight' ? c.accentCyan : c.accentPink;
  const heroValue = (p: ChartPoint): number | undefined => {
    if (!isTracked(p)) return undefined;
    if (mode === 'total') return p.total;
    return mode === 'flight' ? p.minFlight : (p.selectedHotel ?? p.hotel);
  };
  const heroLine = linePath(heroValue);
  const heroIdx = points.flatMap((p, i) => (heroValue(p) === undefined ? [] : [i]));
  const area =
    heroIdx.length > 0
      ? `${heroLine} L ${x(heroIdx[heroIdx.length - 1])} ${pad.t + innerH} L ${x(heroIdx[0])} ${pad.t + innerH} Z`
      : '';

  // Nothing selected on a single-leg layout: the hero line IS the leg's
  // minimum, so a separate dashed min line would just overdraw the same values.
  const soloMinLine =
    (mode === 'flight' && !hasSelectedFlight) || (mode === 'hotel' && !hasSelectedHotel);
  const minFlightLine =
    mode === 'hotel' || soloMinLine ? '' : linePath((p) => (isTracked(p) ? p.minFlight : undefined));
  const selectedFlightLine = hasSelectedFlight ? linePath((p) => p.selectedFlight) : '';
  const hotelLine =
    mode === 'total' || (mode === 'hotel' && !soloMinLine)
      ? linePath((p) => (isTracked(p) ? p.hotel : undefined))
      : '';
  const selectedHotelLine = hasSelectedHotel ? linePath((p) => p.selectedHotel) : '';
  // Google's route history ends where tracking starts and is NOT joined to the
  // tracked line: the two providers' cheapest fares can differ, and a joined
  // segment would draw that difference as a fake jump.
  const routeLine = routePoints.length > 0 ? linePath((p) => p.routeHistory) : '';

  const last = points[points.length - 1];

  const placedMarkers = markers.flatMap((m) => {
    const index = purchaseMarkerIndex(points, m.day);
    return index === null
      ? []
      : [{ ...m, index, color: m.kind === 'flight' ? c.accentCyan : c.accentPink }];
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
            color: c.primary,
            dashed: false,
            valueOf: (p: ChartPoint) => (isTracked(p) ? p.total : undefined),
          },
        ]
      : []),
    ...(mode !== 'hotel'
      ? [
          {
            label: 'Flight (min)',
            color: c.accentCyan,
            dashed: !soloMinLine,
            valueOf: (p: ChartPoint) => (isTracked(p) ? p.minFlight : undefined),
          },
        ]
      : []),
    ...(routeLine
      ? [
          {
            label: 'Route history (Google)',
            color: c.accentCyan,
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
            color: c.accentCyan,
            dashed: false,
            valueOf: (p: ChartPoint) => p.selectedFlight,
          },
        ]
      : []),
    ...(mode !== 'flight'
      ? [
          {
            label: 'Hotel (min)',
            color: c.accentPink,
            dashed: !soloMinLine,
            valueOf: (p: ChartPoint) => (isTracked(p) ? p.hotel : undefined),
          },
        ]
      : []),
    ...(hasSelectedHotel
      ? [
          {
            label: selectedHotelLabel || 'Selected hotel',
            color: c.accentPink,
            dashed: false,
            valueOf: (p: ChartPoint) => p.selectedHotel,
          },
        ]
      : []),
  ];

  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(hi, lo));

  // Day labels for every point, evenly thinned (keeping both ends) once the
  // width can't fit them all without crowding. The end labels are clamped
  // inside the chart, which shifts them toward the middle — so also drop any
  // middle label whose point sits too close to a clamped end label.
  const X_LABEL_W = 60;
  const labelCenter = (i: number) => clamp(x(i) - X_LABEL_W / 2, 0, w - X_LABEL_W) + X_LABEL_W / 2;
  const maxXLabels = Math.max(2, Math.min(Math.floor(innerW / (X_LABEL_W * 0.8)), 8));
  const labelCount = Math.min(points.length, maxXLabels);
  const xLabelIdx = [
    ...new Set(
      Array.from({ length: labelCount }, (_, i) =>
        Math.round((i * (points.length - 1)) / Math.max(labelCount - 1, 1)),
      ),
    ),
  ].filter(
    (i, k, arr) =>
      k === 0 ||
      k === arr.length - 1 ||
      (x(i) - labelCenter(arr[0]) >= 40 && labelCenter(arr[arr.length - 1]) - x(i) >= 40),
  );
  const indexAt = (locationX: number): number =>
    clamp(Math.round(((locationX - pad.l) / innerW) * n), 0, points.length - 1);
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
            <Defs>
              <SvgGradient id="heroFill" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={heroColor} stopOpacity={0.22} />
                <Stop offset="1" stopColor={heroColor} stopOpacity={0.02} />
              </SvgGradient>
            </Defs>
            {ticks.map((g) => (
              <Line
                key={g}
                x1={pad.l}
                x2={w - pad.r}
                y1={y(g)}
                y2={y(g)}
                stroke={c.hairline}
                strokeWidth={1}
              />
            ))}
            {/* Google's typical fare range for the route (Flight view only). */}
            {band ? (
              <Rect
                x={pad.l}
                y={y(band.high)}
                width={innerW}
                height={Math.max(y(band.low) - y(band.high), 0)}
                fill={c.accentCyan}
                fillOpacity={0.12}
              />
            ) : null}
            {area ? <Path d={area} fill="url(#heroFill)" /> : null}
            {placedMarkers.map((m) => (
              <Line
                key={`marker-${m.kind}`}
                testID={`chart-marker-${m.kind}`}
                x1={x(m.index)}
                x2={x(m.index)}
                y1={pad.t}
                y2={pad.t + innerH}
                stroke={m.color}
                strokeWidth={1.5}
                strokeDasharray="2 3"
              />
            ))}
            {routeLine ? (
              <Path
                d={routeLine}
                stroke={c.accentCyan}
                strokeWidth={1.5}
                strokeDasharray="1 4"
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {minFlightLine ? (
              <Path
                d={minFlightLine}
                stroke={c.accentCyan}
                strokeWidth={2}
                strokeDasharray="5 4"
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {hotelLine ? (
              <Path
                d={hotelLine}
                stroke={c.accentPink}
                strokeWidth={2}
                strokeDasharray="5 4"
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {selectedHotelLine ? (
              <Path
                d={selectedHotelLine}
                stroke={c.accentPink}
                strokeWidth={mode === 'hotel' ? 2.5 : 2}
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {mode === 'total' && heroLine ? (
              <Path d={heroLine} stroke={c.primary} strokeWidth={2.5} strokeLinecap="round" fill="none" />
            ) : null}
            {selectedFlightLine ? (
              <Path
                d={selectedFlightLine}
                stroke={c.accentCyan}
                strokeWidth={2.5}
                strokeLinecap="round"
                fill="none"
              />
            ) : null}
            {soloMinLine && heroLine ? (
              <Path d={heroLine} stroke={heroColor} strokeWidth={2.5} strokeLinecap="round" fill="none" />
            ) : null}
            {/* A plain dot per tracked day on the hero line; the scrub popup
                names the day's provider. The last day gets the "current" dot. */}
            {points.slice(0, -1).map((p, i) => {
              const hv = heroValue(p);
              return mode !== 'hotel' && hv !== undefined ? (
                <Circle key={`day-${i}`} cx={x(i)} cy={y(hv)} r={3} fill={heroColor} stroke="#FFFFFF" strokeWidth={1.5} />
              ) : null;
            })}
            {last && heroValue(last) !== undefined ? (
              <Circle
                cx={x(points.length - 1)}
                cy={y(heroValue(last) as number)}
                r={5}
                fill={heroColor}
                stroke="#FFFFFF"
                strokeWidth={2}
              />
            ) : null}
            {activeIdx !== null && active ? (
              <>
                <Line
                  x1={x(activeIdx)}
                  x2={x(activeIdx)}
                  y1={pad.t}
                  y2={pad.t + innerH}
                  stroke={c.textFaint}
                  strokeWidth={1}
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
                      stroke="#FFFFFF"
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
                  style={[
                    styles.tickLabel,
                    { color: c.textMuted, fontFamily: tokens.font[600], top: y(t) - 6 },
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
                style={[
                  styles.xLabel,
                  {
                    color: c.textMuted,
                    fontFamily: tokens.font[600],
                    width: X_LABEL_W,
                    left: clamp(x(i) - X_LABEL_W / 2, 0, w - X_LABEL_W),
                  },
                ]}
              >
                {points[i].label}
              </Text>
            ))
          : null}
        {/* Marker labels sit at the foot of the plot (clear of the Now badge),
            beside their line and growing inward, so one at the right edge
            stays inside. */}
        {w > 0
          ? placedMarkers.map((m, k) => {
              const lx = x(m.index);
              const side = lx < w / 2 ? { left: lx + 4 } : { right: Math.max(w - lx + 4, 0) };
              return (
                <Text
                  key={`marker-label-${m.kind}`}
                  testID={`chart-marker-label-${m.kind}`}
                  numberOfLines={1}
                  style={[
                    styles.markerLabel,
                    side,
                    {
                      bottom: pad.b + 4 + k * 16,
                      color: m.color,
                      backgroundColor: c.card,
                      fontFamily: tokens.font[700],
                    },
                  ]}
                >
                  {m.label}
                </Text>
              );
            })
          : null}
        {activeIdx === null ? (
          <View style={[styles.nowBadge, { backgroundColor: c.primary, borderRadius: tokens.radius.pill }]}>
            <Text style={{ color: '#FFFFFF', fontFamily: tokens.font[800], fontSize: 11 }}>{nowLabel}</Text>
          </View>
        ) : null}
        {activeIdx !== null && active ? (
          <View
            pointerEvents="none"
            onLayout={(e) => setTipW(e.nativeEvent.layout.width)}
            style={[
              styles.tooltip,
              tokens.shadow.cardOnCanvas,
              {
                backgroundColor: c.card,
                borderColor: c.hairlineAlt,
                borderRadius: tokens.radius.inner,
                left: clamp(x(activeIdx) - tipW / 2, 4, w - tipW - 4),
                opacity: tipW > 0 ? 1 : 0,
              },
            ]}
          >
            <Text style={[styles.tooltipDay, { color: c.textMuted, fontFamily: tokens.font[700] }]}>
              {active.provider ? `${active.label} · via ${providerLabel(active.provider)}` : active.label}
            </Text>
            {series.map((s) => {
              const v = s.valueOf(active);
              return v === undefined ? null : (
                <View key={s.label} style={styles.tooltipRow}>
                  <View style={[styles.tooltipDot, { backgroundColor: s.color }]} />
                  <Text
                    numberOfLines={1}
                    style={[styles.tooltipLabel, { color: c.textBodyAlt, fontFamily: tokens.font[600] }]}
                  >
                    {s.label}
                  </Text>
                  <Text style={[styles.tooltipPrice, { color: c.textStrong, fontFamily: tokens.font[800] }]}>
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
              style={[styles.legendLabel, { color: c.textMuted, fontFamily: tokens.font[600] }]}
            >
              {item.label}
            </Text>
          </View>
        ))}
        {band ? (
          <View style={styles.legendItem}>
            <View style={[styles.legendBand, { backgroundColor: c.accentCyan }]} />
            <Text
              numberOfLines={1}
              style={[styles.legendLabel, { color: c.textMuted, fontFamily: tokens.font[600] }]}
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
  nowBadge: { position: 'absolute', top: 8, right: 8, paddingHorizontal: 8, paddingVertical: 3 },
  tickLabel: { position: 'absolute', left: 0, fontSize: 9 },
  xLabel: { position: 'absolute', bottom: 0, fontSize: 9, textAlign: 'center' },
  tooltip: {
    position: 'absolute',
    top: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    gap: 2,
    maxWidth: 200,
  },
  tooltipDay: { fontSize: 10 },
  tooltipRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  tooltipDot: { width: 6, height: 6, borderRadius: 3 },
  tooltipLabel: { fontSize: 10, flexShrink: 1 },
  tooltipPrice: { fontSize: 11 },
  legendRow: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2, marginTop: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '48%' },
  legendKey: { width: 14, height: 2, borderRadius: 1 },
  legendKeyDashed: { width: 14, height: 2, flexDirection: 'row', justifyContent: 'space-between' },
  legendDash: { width: 5, height: 2, borderRadius: 1 },
  legendDot: { width: 2, height: 2, borderRadius: 1 },
  markerLabel: { position: 'absolute', fontSize: 9, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 4, overflow: 'hidden' },
  legendBand: { width: 10, height: 8, borderRadius: 2, opacity: 0.25 },
  legendLabel: { fontSize: 10 },
});
