"use client";

import { useState } from "react";
import { airlineLogoUrl } from "@/lib/airlines";
import { airlineChip } from "@/lib/aurora";
import styles from "./airline-chip.module.css";

/**
 * One chip: the carrier's real logo when we know the airline
 * (see airlineLogoUrl), falling back to the monogram for unknown
 * carriers or when the image fails to load. The logo sits on a light tile
 * so colored marks stay legible in dark mode; the monogram is ink on surface.
 */
function ChipVisual({ code, behind, size }: { code: string | null | undefined; behind?: boolean; size?: number }) {
  // Track the URL that failed (not a boolean) so a re-render with a different
  // carrier on the same component instance retries that carrier's logo.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const logoUrl = airlineLogoUrl(code);
  const behindClass = behind ? ` ${styles.behind}` : "";
  // A size other than the 40 default scales the tile, its mark and the overlap.
  const tile = size
    ? { width: size, height: size, fontSize: Math.round(size * 0.33), ...(behind ? { marginRight: -Math.round(size * 0.375) } : {}) }
    : undefined;
  const mark = size ? { width: Math.round(size * 0.7), height: Math.round(size * 0.7) } : undefined;

  if (logoUrl && failedUrl !== logoUrl) {
    return (
      <span className={`${styles.chip} ${styles.logoChip}${behindClass}`} style={tile}>
        {/* Decorative: the airline name renders as adjacent text. */}
        <img src={logoUrl} alt="" referrerPolicy="no-referrer" style={mark} onError={() => setFailedUrl(logoUrl)} />
      </span>
    );
  }
  const chip = airlineChip(code);
  return (
    <span className={`${styles.chip}${behindClass}`} style={tile}>
      {chip.initials}
    </span>
  );
}

export function AirlineChip({
  carrierCode,
  secondaryCode,
  size,
}: {
  carrierCode: string | null | undefined;
  secondaryCode?: string | null;
  /** Tile size in px; 40 when unset. */
  size?: number;
}) {
  return (
    <span className={styles.stack}>
      {secondaryCode != null && <ChipVisual code={secondaryCode} behind size={size} />}
      <ChipVisual code={carrierCode} size={size} />
    </span>
  );
}
