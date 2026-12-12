import { Skeleton } from "../../components/ui/skeleton";
import { SignBand } from "../../components/shell/sign-band";
import styles from "./page.module.css";

/** Route-level skeleton for /trips: the band, then the list's skeleton rows. */
export default function TripsLoading() {
  return (
    <>
      <SignBand title="Your trips" />
      <div className={styles.home}>
        <section className={styles.listArea} aria-busy="true">
          <div className={styles.colHead}>
            <h2 className={styles.colTitle}>Trips</h2>
          </div>
          {[1, 2, 3].map((i) => (
            <div key={i} className={styles.skeletonRow} data-testid="trip-row-skeleton">
              <Skeleton className="h-5 w-[45%]" />
              <Skeleton className="h-4 w-[70%]" />
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
