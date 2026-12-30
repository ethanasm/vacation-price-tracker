import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ChevronDown, ChevronRight } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import {
  hotelSummary,
  MIN_STAR_RATINGS,
  ROOM_TYPES,
  roomsTooSmall,
  VIEW_TYPES,
  type HotelFilters,
} from '@/lib/trip-filters';
import { ChoiceChips } from './choice-chips';
import { SelectField } from './select-field';

const ROOM_OPTIONS = Array.from({ length: 9 }, (_, i) => ({
  value: String(i + 1),
  label: i === 0 ? '1 Room' : `${i + 1} Rooms`,
}));
const PER_ROOM_OPTIONS = Array.from({ length: 4 }, (_, i) => ({
  value: String(i + 1),
  label: i === 0 ? '1 Adult' : `${i + 1} Adults`,
}));

/** The hotel card's filters on the create and edit forms, closed to one line until opened. */
export function HotelFiltersFields({
  value,
  onChange,
  travelers,
  testIDPrefix,
}: {
  value: HotelFilters;
  onChange: (next: HotelFilters) => void;
  travelers: number;
  testIDPrefix: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const [open, setOpen] = React.useState(false);
  const tooSmall = roomsTooSmall(value.rooms, value.adultsPerRoom, travelers);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID={`${testIDPrefix}-hotel-filters`}
        onPress={() => setOpen((v) => !v)}
        style={styles.header}
      >
        <View style={styles.fill}>
          <Text style={{ color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5 }}>Rooms and star rating</Text>
          {open ? null : (
            <Text style={[styles.summary, { color: c.muted, fontFamily: tokens.font[500] }]}>{hotelSummary(value)}</Text>
          )}
        </View>
        <Chevron color={c.ink} size={18} strokeWidth={2.5} />
      </Pressable>
      {tooSmall ? (
        <Text
          accessibilityLiveRegion="polite"
          testID={`${testIDPrefix}-rooms-warning`}
          style={[styles.warning, { color: c.ink, fontFamily: tokens.font[700] }]}
        >
          {tooSmall}
        </Text>
      ) : null}
      {open ? (
        <View style={styles.body}>
          <View style={styles.row}>
            <View style={styles.fill}>
              <SelectField
                label="Rooms"
                value={String(value.rooms)}
                options={ROOM_OPTIONS}
                onChange={(rooms) => onChange({ ...value, rooms: Number(rooms) })}
                testID={`${testIDPrefix}-rooms`}
              />
            </View>
            <View style={styles.fill}>
              <SelectField
                label="Adults per room"
                value={String(value.adultsPerRoom)}
                options={PER_ROOM_OPTIONS}
                onChange={(adults) => onChange({ ...value, adultsPerRoom: Number(adults) })}
                testID={`${testIDPrefix}-adults-per-room`}
              />
            </View>
          </View>
          <SelectField
            label="Minimum star rating"
            value={value.minStarRating}
            options={MIN_STAR_RATINGS}
            onChange={(minStarRating) => onChange({ ...value, minStarRating })}
            testID={`${testIDPrefix}-stars`}
          />
          <ChoiceChips
            label="Room types"
            options={ROOM_TYPES}
            value={value.roomTypes}
            onChange={(roomTypes) => onChange({ ...value, roomTypes })}
            testID={`${testIDPrefix}-room-types`}
          />
          <ChoiceChips
            label="Views"
            options={VIEW_TYPES}
            value={value.views}
            onChange={(views) => onChange({ ...value, views })}
            testID={`${testIDPrefix}-views`}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  summary: { fontSize: 13.5, lineHeight: 19, marginTop: 2 },
  warning: { fontSize: 13.5, lineHeight: 19, marginTop: 4 },
  body: { marginTop: 10 },
  row: { flexDirection: 'row', gap: 12 },
});
