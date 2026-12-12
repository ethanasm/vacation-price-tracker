import React from 'react';
import { Modal, Pressable, Text, View, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RefreshCw, Pause, Play, Pencil, Trash2, type LucideIcon } from 'lucide-react-native';
import { Button } from './button';
import { useTheme } from '@/lib/theme';
import { CENTERED_SHEET_MAX_WIDTH, tripsLayout } from '@/lib/layout/trips-layout';
import type { TripSummary } from '@/lib/api/client';
import { nothingLeftToTrack } from '@/lib/purchases';

/**
 * Every orientation, so an iPad rotated with the sheet open keeps the sheet
 * (iOS Modal defaults to portrait only) and it re-lays out for the new width
 * class: bottom sheet when compact, centred from medium.
 */
const ALL_ORIENTATIONS = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'] as const;

function ActionRow({
  icon: Icon,
  label,
  onPress,
  destructive = false,
  disabled = false,
  testID,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  testID?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const color = destructive ? tokens.color.stop : tokens.color.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.row,
        {
          borderRadius: tokens.radius.chip,
          backgroundColor: pressed ? tokens.color.soft : 'transparent',
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      <Icon color={color} size={20} strokeWidth={2.5} />
      <Text style={{ color, fontFamily: tokens.font[700], fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

/**
 * The trip action sheet, opened from a trip card's "Actions" button or a long
 * press — the mobile twin of web's row Actions menu (trip-row-actions.tsx):
 * Refresh and Pause/Resume (both hidden for expired trips, which Skiplagged
 * can no longer price), Edit, and a destructive Delete, then Cancel. A bottom
 * sheet when compact, a centred panel from medium (wf.css `.sheetp`). Purely
 * presentational — the screen owns the mutations and closes the sheet by
 * clearing `trip`.
 */
export function TripActionSheet({
  trip,
  onClose,
  onRefresh,
  onToggleStatus,
  onEdit,
  onDelete,
}: {
  trip: TripSummary | null;
  onClose: () => void;
  onRefresh: (trip: TripSummary) => void;
  onToggleStatus: (trip: TripSummary) => void;
  onEdit: (trip: TripSummary) => void;
  onDelete: (trip: TripSummary) => void;
}): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  const centered = tripsLayout(widthClass).sheet === 'centered';

  // Keep rendering the last trip while the Modal slides out (trip goes null on
  // close, but the sheet body shouldn't vanish mid-animation).
  const [lastTrip, setLastTrip] = React.useState(trip);
  if (trip && trip !== lastTrip) setLastTrip(trip);
  const shown = trip ?? lastTrip;

  const isPaused = shown?.status === 'paused';
  const isExpired = shown?.status === 'expired';

  return (
    <Modal
      visible={trip !== null}
      transparent
      animationType={centered ? 'fade' : 'slide'}
      supportedOrientations={[...ALL_ORIENTATIONS]}
      onRequestClose={onClose}
    >
      <View style={[styles.fill, centered ? styles.fillCentered : null]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close trip actions"
          style={[styles.backdrop, { backgroundColor: c.scrim }]}
          onPress={onClose}
          testID="trip-action-sheet-backdrop"
        />
        {shown ? (
          <View
            testID="trip-action-sheet"
            accessibilityViewIsModal
            style={[
              styles.sheet,
              { backgroundColor: c.surface, borderColor: c.ink },
              centered
                ? [styles.sheetCentered, { borderRadius: tokens.radius.panel }]
                : {
                    borderTopLeftRadius: tokens.radius.sheet,
                    borderTopRightRadius: tokens.radius.sheet,
                    borderBottomWidth: 0,
                    paddingBottom: Math.max(insets.bottom, 12) + 8,
                  },
            ]}
          >
            {centered ? null : <View style={[styles.handle, { backgroundColor: c.soft }]} />}
            <Text
              accessibilityRole="header"
              numberOfLines={2}
              style={[styles.title, { color: c.ink, fontFamily: tokens.font[800] }]}
            >
              {shown.name}
            </Text>
            <Text numberOfLines={1} style={[styles.subtitle, { color: c.muted, fontFamily: tokens.font[700] }]}>
              {`${shown.origin_airport} ↔ ${shown.destination_code}`}
            </Text>

            {!isExpired ? (
              <>
                {/* A fully booked trip has nothing to price (the API refuses with nothing-to-track). */}
                {!nothingLeftToTrack(shown) ? (
                  <ActionRow
                    icon={RefreshCw}
                    label="Refresh"
                    onPress={() => onRefresh(shown)}
                    testID="trip-action-refresh"
                  />
                ) : null}
                <ActionRow
                  icon={isPaused ? Play : Pause}
                  label={isPaused ? 'Resume' : 'Pause'}
                  onPress={() => onToggleStatus(shown)}
                  testID="trip-action-pause"
                />
              </>
            ) : null}
            <ActionRow icon={Pencil} label="Edit" onPress={() => onEdit(shown)} testID="trip-action-edit" />
            <View style={[styles.separator, { backgroundColor: c.bg }]} />
            <ActionRow
              icon={Trash2}
              label="Delete"
              destructive
              onPress={() => onDelete(shown)}
              testID="trip-action-delete"
            />
            <View style={styles.cancel}>
              <Button label="Cancel" variant="secondary" onPress={onClose} testID="trip-action-cancel" />
            </View>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  fillCentered: { justifyContent: 'center', alignItems: 'center', padding: 24 },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  sheet: { borderWidth: 2, paddingHorizontal: 16, paddingTop: 10 },
  sheetCentered: { width: '100%', maxWidth: CENTERED_SHEET_MAX_WIDTH, padding: 20 },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3, marginBottom: 12 },
  title: { fontSize: 20, lineHeight: 25 },
  subtitle: { fontSize: 13.5, marginTop: 2, marginBottom: 8 },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 },
  separator: { height: 2, marginVertical: 6 },
  cancel: { marginTop: 10 },
});
