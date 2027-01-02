import React from 'react';
import { View } from 'react-native';
import { PlanScreen } from '@/components/journeys/plan-screen';
import { SubscribeScreen } from '@/components/subscribe-screen';
import { useFeatures } from '@/components/use-features';
import { useTheme } from '@/lib/theme';

export default function SubscribeRoute(): React.JSX.Element {
  const { tokens } = useTheme();
  const { journeysV2, known } = useFeatures();
  // The old design would only flash by.
  if (!known) return <View style={{ flex: 1, backgroundColor: tokens.color.bg }} />;
  return journeysV2 ? <PlanScreen /> : <SubscribeScreen />;
}
