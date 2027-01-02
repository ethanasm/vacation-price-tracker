import React from 'react';
import { PageWait } from '@/components/journeys/page-wait';
import { PlanScreen } from '@/components/journeys/plan-screen';
import { SubscribeScreen } from '@/components/subscribe-screen';
import { useFeatures } from '@/components/use-features';

export default function SubscribeRoute(): React.JSX.Element {
  const { journeysV2, ready } = useFeatures();
  if (!ready) return <PageWait locked />;
  return journeysV2 ? <PlanScreen /> : <SubscribeScreen />;
}
