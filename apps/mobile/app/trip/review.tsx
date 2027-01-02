/** Review prices, before a trip is tracked (`journeys_v2`). Web twin: apps/web/src/app/trips/review. */
import React from 'react';
import { Redirect } from 'expo-router';
import { ReviewScreen } from '@/components/journeys/review-screen';
import { useFeatures } from '@/components/use-features';

export default function ReviewPricesScreen(): React.JSX.Element | null {
  const { known, journeysV2 } = useFeatures();
  if (!known) return null;
  return journeysV2 ? <ReviewScreen /> : <Redirect href="/" />;
}
