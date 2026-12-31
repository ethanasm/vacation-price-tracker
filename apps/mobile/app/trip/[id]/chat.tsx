/**
 * The assistant about one trip, opened from its verdict (web twin: the chat
 * column on the trip page, components/trip/trip-chat.tsx). It knows which trip
 * is open, and its prices and verdict. `q` is the question whose button opened
 * it, asked at once.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSheetTop } from '@/components/keyboard-scroll';
import { Assistant } from '@/components/chat/assistant';
import { SignBand } from '@/components/aurora/sign-band';
import { useApiClient } from '@/lib/api/provider';
import { useAuth } from '@/lib/auth';
import { X } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { tripQuestion } from '@/lib/trip-chat';

export default function TripChatScreen(): React.JSX.Element {
  const { id, q } = useLocalSearchParams<{ id: string; q?: string }>();
  const { tokens } = useTheme();
  const api = useApiClient();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { sheetTop, onLayout } = useSheetTop();
  // The trip page's query: its name is already there.
  const { user, isLoading: signInLoading } = useAuth();
  const { data } = useQuery({
    queryKey: ['trip', id],
    queryFn: () => api.getTrip(id),
    enabled: !signInLoading && user !== null,
  });
  return (
    <View onLayout={onLayout} style={[styles.fill, { backgroundColor: tokens.color.bg, paddingBottom: insets.bottom }]}>
      <SignBand
        title="Assistant"
        subtitle={data ? `About ${data.trip.name}` : ' '}
        back={{ label: 'Close', icon: X, testID: 'trip-chat-close', onPress: () => router.back() }}
      />
      <Assistant tripId={id} question={tripQuestion(q)} sheetTop={sheetTop} onTripDeleted={() => router.dismissAll()} />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
