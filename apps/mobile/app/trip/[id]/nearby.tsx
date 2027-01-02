/** A trip's Nearby Dates (`compare_weeks`). Web twin: apps/web/src/app/trips/[tripId]/nearby. */
import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { CompareGate } from '@/components/compare/compare-screen';

export default function NearbyDatesScreen(): React.JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <CompareGate key={id} tripId={id} />;
}
