import { Skeleton } from "@/components/ui/skeleton";
import { Panel } from "@/components/ui/panel";
import { SignBand } from "@/components/shell/sign-band";
import styles from "./page.module.css";

export default function EditTripLoading() {
  return (
    <>
      <SignBand title="Edit trip" back={{ href: "/trips", label: "Trips" }} />
      <div className={styles.container}>
        <div className={styles.form} aria-busy="true">
          <Panel className={styles.skeletonPanel}>
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-12 w-full" />
            <div className="grid gap-4 min-[700px]:grid-cols-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
            <div className="grid gap-4 min-[700px]:grid-cols-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          </Panel>
          <Panel>
            <Skeleton className="h-11 w-48" />
          </Panel>
          <Panel>
            <Skeleton className="h-11 w-44" />
          </Panel>
          <div className={styles.actions}>
            <Skeleton className="h-11 w-24" />
            <Skeleton className="h-11 w-32" />
          </div>
        </div>
      </div>
    </>
  );
}
