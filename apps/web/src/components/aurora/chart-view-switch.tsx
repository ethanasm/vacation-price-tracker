import type { ChartView } from "@/lib/price-history";
import styles from "./chart-view-switch.module.css";

const LABELS: Record<ChartView, string> = {
  total: "Total",
  flight: "Flight",
  hotel: "Hotel",
};

/** Segmented Total | Flight | Hotel control for the price chart (radio group). */
export function ChartViewSwitch({
  views,
  value,
  onChange,
}: {
  views: ChartView[];
  value: ChartView;
  onChange: (view: ChartView) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Chart view" className={styles.track}>
      {views.map((view) => (
        <button
          key={view}
          type="button"
          role="radio"
          aria-checked={view === value}
          className={view === value ? `${styles.seg} ${styles.on}` : styles.seg}
          onClick={() => onChange(view)}
        >
          {LABELS[view]}
        </button>
      ))}
    </div>
  );
}
