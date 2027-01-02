"use client";

import { notFound } from "next/navigation";
import { useFeatures } from "@/context/FeaturesContext";
import { PageWait } from "@/components/trip-detail/page-wait";
import { ComparePage } from "./compare-page";

/** Comparing dates, or a page that doesn't exist while the `compare_weeks` switch is off. */
export function CompareGate({ tripId }: Readonly<{ tripId?: string }>) {
  const { compareWeeks, ready } = useFeatures();
  if (!ready) return <PageWait />;
  if (!compareWeeks) notFound();
  return <ComparePage tripId={tripId} />;
}
