"use client";

import { notFound } from "next/navigation";
import { useFeatures } from "@/context/FeaturesContext";
import { PageWait } from "@/components/trip-detail/page-wait";
import { ReviewPage } from "./review-page";

/** Review prices, or a page that doesn't exist while the `journeys_v2` switch is off. */
export function ReviewGate() {
  const { journeysV2, ready } = useFeatures();
  if (!ready) return <PageWait title="Review prices" />;
  if (!journeysV2) notFound();
  return <ReviewPage />;
}
