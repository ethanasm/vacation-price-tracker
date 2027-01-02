/** Review prices, before a trip is tracked (`journeys_v2`). Web twin: apps/web/src/app/trips/review. */
import React from 'react';
import { Redirect } from 'expo-router';
import { PageWait } from '@/components/journeys/page-wait';
import { ReviewScreen } from '@/components/journeys/review-screen';
import { useFeatures } from '@/components/use-features';

export default function ReviewPricesScreen(): React.JSX.Element {
  const { ready, journeysV2 } = useFeatures();
  if (!ready) return <PageWait title="Review prices" />;
  return journeysV2 ? <ReviewScreen /> : <Redirect href="/" />;
}
