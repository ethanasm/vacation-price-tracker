import { Skeleton } from "@/components/ui/skeleton";
import { SignBand } from "@/components/shell/sign-band";
import styles from "./page.module.css";

/** Route-level skeleton: the band, then pick, verdict and chart in the page grid. */
export default function TripDetailLoading() {
  return (
    <>
      <SignBand title="Trip" back={{ href: "/trips", label: "Trips" }} />
      <div className={styles.page}>
        <div className={styles.trip}>
          <section className={`${styles.panel} ${styles.pick}`}>
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="mt-3 h-14 w-4/5" />
            <Skeleton className="mt-3 h-4 w-3/5" />
          </section>
          <section className={`${styles.panel} ${styles.verdictSlot}`}>
            <Skeleton className="h-7 w-2/5" />
            <Skeleton className="mt-3 h-6 w-11/12" />
            <Skeleton className="mt-4 h-2 w-full" />
          </section>
          <section className={`${styles.panel} ${styles.chartPanel}`}>
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="mt-3 h-[220px] w-full" />
          </section>
        </div>
      </div>
    </>
  );
}
