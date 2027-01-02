import React from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useMutation } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApiClient } from '@/lib/api/provider';
import { useTheme } from '@/lib/theme';
import type { BookingOption, BookingTicket, PurchaseKind } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import {
  arrivedLine,
  BOOK_COPY,
  BOOK_FAILED,
  checkedLine,
  moveLine,
  openedTotal,
  othersLine,
  sellerUrl,
  splitOptions,
  type Opened,
} from '@/lib/booking';
import { API_URL } from '@/lib/env';
import { formatMoney } from '@/lib/purchases';
import { ExternalLink } from '@/lib/icons';
import { BottomSheet } from './bottom-sheet';
import { ButtonRow } from './button-row';
import { Button } from './button';
import { GlassSurface } from './glass-surface';

function Option({ option, onOpen }: { option: BookingOption; onOpen: () => void }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const muted = { color: c.muted, fontFamily: tokens.font[600] };
  const { link } = option;
  return (
    <View style={[styles.option, { borderTopColor: c.soft }]}>
      <View style={styles.top}>
        <View style={styles.flex}>
          <Text style={[styles.seller, { color: c.ink, fontFamily: tokens.font[800] }]}>
            {option.name ? `${option.seller} · ${option.name}` : option.seller}
          </Text>
          {option.tracked ? <Text style={[styles.small, { color: c.muted, fontFamily: tokens.font[700] }]}>The price you track</Text> : null}
        </View>
        <Text style={[styles.price, { color: c.ink, fontFamily: tokens.font[900] }]}>{formatMoney(option.price)}</Text>
      </View>
      {(option.includes ?? []).map((line) => (
        <Text key={line} style={[styles.small, muted]}>{`• ${line}`}</Text>
      ))}
      {link ? (
        <Button
          label={`Book at ${option.seller}`}
          variant={option.tracked ? 'primary' : 'secondary'}
          icon={ExternalLink}
          accessibilityLabel={`Book at ${option.seller}, ${formatMoney(option.price)}, opens in your browser`}
          onPress={() => {
            Linking.openURL(sellerUrl(API_URL, link)).then(onOpen, () =>
              Alert.alert("Couldn't open the seller's site", 'Please try again in a moment.'),
            );
          }}
        />
      ) : (
        <Text style={[styles.small, muted]}>No link to this seller. Look for it on their site.</Text>
      )}
    </View>
  );
}

function Ticket({
  kind,
  ticket,
  onOpen,
}: {
  kind: PurchaseKind;
  ticket: BookingTicket;
  onOpen: (option: BookingOption) => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const { fits, others } = splitOptions(ticket);
  const [showsOthers, setShowsOthers] = React.useState(false);
  const move = moveLine(ticket);
  const body = [styles.body, { color: c.ink, fontFamily: tokens.font[600] }];
  const list = (options: BookingOption[]) =>
    options.map((option, i) => (
      <Option key={`${option.seller}-${option.price}-${i}`} option={option} onOpen={() => onOpen(option)} />
    ));
  return (
    <View style={styles.ticket}>
      <Text accessibilityRole="header" style={[styles.route, { color: c.ink, fontFamily: tokens.font[800] }]}>
        {ticket.title}
      </Text>
      <Text style={[styles.small, { color: c.muted, fontFamily: tokens.font[600] }]}>{ticket.detail}</Text>
      {move ? <Text style={[styles.body, { color: c.ink, fontFamily: tokens.font[700] }]}>{move}</Text> : null}
      {ticket.note ? <Text style={body}>{ticket.note}</Text> : null}
      {ticket.problem ? <Text style={body}>{ticket.problem}</Text> : null}
      {list(fits)}
      {fits.length === 0 && others.length > 0 ? (
        <Text style={body}>{"Nothing for sale now fits this trip's settings."}</Text>
      ) : null}
      {showsOthers ? list(others) : null}
      {others.length > 0 && !showsOthers ? (
        <Button
          label={othersLine(kind, others.length)}
          variant="secondary"
          testID="book-show-others"
          onPress={() => setShowsOthers(true)}
        />
      ) : null}
    </View>
  );
}

function BookBody({
  tripId,
  kind,
  onClose,
  onBooked,
}: {
  tripId: string;
  kind: PurchaseKind;
  onClose: () => void;
  onBooked: (paid: number, listed: string | null) => void;
}): React.JSX.Element {
  const api = useApiClient();
  const { tokens } = useTheme();
  const c = tokens.color;
  const copy = BOOK_COPY[kind];
  const [opened, setOpened] = React.useState<Opened>({});
  const sellers = useMutation({ mutationFn: () => api.bookingOptions(tripId, kind) });
  const { mutate, data: found, error } = sellers;
  React.useEffect(() => mutate(), [mutate]);
  const failed = error ? (error instanceof ApiError && error.detail) || BOOK_FAILED : null;
  React.useEffect(() => {
    const news = found ? arrivedLine(found) : failed;
    if (news) AccessibilityInfo.announceForAccessibility(news);
  }, [found, failed]);
  const paid = found ? openedTotal(found.tickets, opened) : null;
  const text = [styles.body, { color: c.ink, fontFamily: tokens.font[600] }];
  return (
    <>
      <Text accessibilityRole="header" style={[styles.title, { color: c.ink, fontFamily: tokens.font[tokens.type.dialogTitle.weight] }]}>
        {copy.title}
      </Text>
      <Text style={[styles.small, { color: c.muted, fontFamily: tokens.font[600] }]}>
        {found ? checkedLine(found) : "You book and pay on the seller's site."}
      </Text>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
        {failed ? (
          <View style={styles.ticket}>
            <Text accessibilityRole="alert" style={text}>
              {failed}
            </Text>
            <Button label="Try again" variant="secondary" onPress={() => mutate()} />
          </View>
        ) : found ? (
          found.tickets.map((ticket, i) => (
            <Ticket
              key={ticket.ticket_id ?? ticket.title}
              kind={kind}
              ticket={ticket}
              onOpen={(option) => setOpened((now) => ({ ...now, [i]: option }))}
            />
          ))
        ) : (
          <View style={styles.loading}>
            <ActivityIndicator color={c.ink} />
            <Text style={[text, styles.flex]}>{copy.loading}</Text>
          </View>
        )}
      </ScrollView>
      {paid !== null ? (
        <Text style={[styles.body, { color: c.ink, fontFamily: tokens.font[800] }]}>{copy.asked}</Text>
      ) : null}
      <ButtonRow>
        <Button label={paid === null ? 'Close' : 'Not yet'} variant="secondary" testID="book-close" onPress={onClose} />
        {paid !== null ? (
          <Button label="Yes, I booked" testID="book-done" onPress={() => onBooked(paid, opened[0]?.free_cancellation_until ?? null)} />
        ) : null}
      </ButtonRow>
    </>
  );
}

/**
 * Bottom sheet with who sells the trip's flights or hotel now: the mobile twin
 * of web's BookDialog. A seller opens in the phone's browser; once one was
 * opened for every ticket it asks whether the user booked, and `onBooked` gets
 * what those prices come to and, for a hotel, the last day the listing says it can be
 * cancelled for free. Open while `kind` is set.
 */
export function BookSheet({
  tripId,
  kind,
  onClose,
  onBooked,
}: {
  tripId: string;
  kind: PurchaseKind | null;
  onClose: () => void;
  onBooked: (kind: PurchaseKind, paid: number, listed: string | null) => void;
}): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const dialog = widthClass !== 'compact';
  const insets = useSafeAreaInsets();
  // Keep the last card on screen while the Modal fades out.
  const [lastKind, setLastKind] = React.useState(kind);
  if (kind && kind !== lastKind) setLastKind(kind);
  const shown = kind ?? lastKind;
  return (
    <BottomSheet open={kind !== null} onClose={onClose} closeLabel="Close" centered={dialog}>
      {shown ? (
        <GlassSurface
          testID="book-sheet"
          style={[
            styles.sheet,
            { borderColor: c.ink },
            dialog
              ? [styles.dialog, { borderRadius: tokens.radius.panel }]
              : {
                  borderTopLeftRadius: tokens.radius.sheet,
                  borderTopRightRadius: tokens.radius.sheet,
                  borderBottomWidth: 0,
                  paddingBottom: Math.max(insets.bottom, 16) + 14,
                },
          ]}
        >
          {dialog ? null : <View style={[styles.handle, { backgroundColor: c.soft }]} />}
          <BookBody key={shown} tripId={tripId} kind={shown} onClose={onClose} onBooked={(paid, listed) => onBooked(shown, paid, listed)} />
        </GlassSurface>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { borderWidth: 2, paddingHorizontal: 16, paddingTop: 10, gap: 10, flexShrink: 1 },
  dialog: { width: '100%', maxWidth: 560, padding: 20 },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3 },
  title: { fontSize: 20 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  list: { gap: 20, paddingVertical: 4 },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 24 },
  ticket: { gap: 8 },
  route: { fontSize: 18 },
  option: { borderTopWidth: 2, paddingVertical: 14, gap: 6 },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  flex: { flex: 1, minWidth: 0 },
  seller: { fontSize: 16 },
  price: { fontSize: 20 },
  small: { fontSize: 14, lineHeight: 20 },
  body: { fontSize: 15, lineHeight: 21 },
});
