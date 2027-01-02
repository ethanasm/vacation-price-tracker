import { PageWait } from "@/components/trip-detail/page-wait";

/** Its own, so it never shows the trips list's. */
export default function Loading() {
  return <PageWait title="Review prices" />;
}
