import type { SparkPoint } from "@/lib/api";
import { sparklinePath } from "@/lib/insights";
import styles from "./insights.module.css";

const WIDTH = 88;
const HEIGHT = 30;

/**
 * A side's priced days as a line with a square marker on today, drawn in the
 * tone `className` sets (`--tone`). No axes; the label carries the numbers.
 */
export function Sparkline({
  points,
  label,
  testId,
  className,
}: Readonly<{ points: readonly SparkPoint[]; label: string; testId: string; className?: string }>) {
  const geo = sparklinePath(points, WIDTH, HEIGHT);
  if (!geo) return null;
  return (
    <svg
      role="img"
      aria-label={label}
      data-testid={testId}
      className={`${styles.spark} ${className ?? ""}`}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
    >
      <path d={geo.d} className={styles.sparkLine} />
      <rect x={geo.end.x - 3} y={geo.end.y - 3} width={6} height={6} className={styles.sparkDot} />
    </svg>
  );
}
