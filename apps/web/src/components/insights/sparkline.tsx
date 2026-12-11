import type { SparkPoint } from "@/lib/api";
import { sparklinePath } from "@/lib/insights";
import styles from "./insights.module.css";

const WIDTH = 88;
const HEIGHT = 30;

/** A side's priced days as a line with a dot on today. No axes; the label carries the numbers. */
export function Sparkline({
  points,
  label,
  testId,
}: Readonly<{ points: readonly SparkPoint[]; label: string; testId: string }>) {
  const geo = sparklinePath(points, WIDTH, HEIGHT);
  if (!geo) return null;
  return (
    <svg
      role="img"
      aria-label={label}
      data-testid={testId}
      className={styles.spark}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
    >
      <path d={geo.d} className={styles.sparkLine} />
      <circle cx={geo.end.x} cy={geo.end.y} r={2.75} className={styles.sparkDot} />
    </svg>
  );
}
