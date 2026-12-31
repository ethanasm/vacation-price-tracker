import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";
import { SignBand } from "@/components/shell/sign-band";

/** Route-level skeleton for /trips/settings so navigation never flashes the trips list skeleton. */
export default function SettingsLoading() {
  return (
    <>
      <SignBand title="Settings" back={{ href: "/trips", label: "Trips" }} />
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy="true">
        <div className="mx-auto max-w-[40rem] px-4 py-5 pb-12 medium:px-6">
          <Skeleton className="mb-3 h-9 w-20" />
          <Panel>
            <Skeleton className="mb-3 h-6 w-36" />
            <Skeleton className="mb-4 h-4 w-3/4" />
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3.5 w-5/6" />
              </div>
              <Skeleton className="h-6 w-11 rounded-full" />
            </div>
          </Panel>
          <Panel className="mt-3">
            <Skeleton className="mb-3 h-6 w-28" />
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-3.5 w-4/5" />
              </div>
              <Skeleton className="h-6 w-11 rounded-full" />
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
