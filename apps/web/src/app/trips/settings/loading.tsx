import { PageWait } from "@/components/trip-detail/page-wait";

/** Its own, so opening Settings never shows the trips list's. */
export default function SettingsLoading() {
  return <PageWait title="Settings" />;
}
