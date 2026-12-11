import type { ApiFlightOffer, ApiFlightSegment } from "@/lib/api";
import { getAirlineName, formatDuration } from "@/lib/format";

const CHIP_GRADIENTS: Record<string, string> = {
  AS: "linear-gradient(135deg,#10617F,#093247)",
  UA: "linear-gradient(135deg,#2456C9,#13357F)",
  DL: "linear-gradient(135deg,#C8102E,#7A0A1C)",
};
const FALLBACK_GRADIENT = "linear-gradient(135deg,#A78BFA,#7C3AED)";

const AIRPORT_CITIES: Record<string, string> = {
  DEN: "Denver", SFO: "San Francisco", RDM: "Redmond", LAX: "Los Angeles",
  JFK: "New York", SEA: "Seattle", ORD: "Chicago", DFW: "Dallas",
  ATL: "Atlanta", PHX: "Phoenix", SLC: "Salt Lake City",
};

export function airlineChip(
  carrierCode: string | null | undefined,
): { initials: string; gradient: string } {
  const code = (carrierCode ?? "").toUpperCase();
  if (CHIP_GRADIENTS[code]) {
    return { initials: code, gradient: CHIP_GRADIENTS[code] };
  }
  const initials = code ? code.slice(0, 2).padEnd(2, code[0] ?? "-") : "--";
  return { initials, gradient: FALLBACK_GRADIENT };
}

/**
 * IATA codes with a verified square logo on the Kiwi image CDN — the corpus
 * mirrors the API's carrier table (apps/api/app/core/airlines.py). Gating on
 * the corpus matters because the CDN answers unknown codes with a generic
 * placeholder at HTTP 200, so an onError handler alone can never fall back
 * to the monogram chip.
 */
const AIRLINE_LOGO_CODES = new Set([
  "AA", "AC", "AF", "AM", "AS", "AV", "AY", "AZ", "B6", "BA",
  "CM", "CX", "DL", "DY", "EI", "EK", "EY", "F9", "FI", "FR",
  "G4", "HA", "IB", "JL", "KE", "KL", "LA", "LH", "LX", "MX",
  "NH", "NK", "NZ", "OS", "QF", "QR", "SK", "SN", "SQ", "SY",
  "TK", "TP", "TS", "U2", "UA", "VS", "VY", "W6", "WN", "WS",
  "Y4",
]);

/**
 * Square 64px logo URL for a known carrier, or null → render the monogram
 * chip. Hotlinked from Kiwi's public airline image CDN (the same provider
 * whose MCP serves our flight data); assets are never vendored into the repo.
 */
export function airlineLogoUrl(code?: string | null): string | null {
  const key = (code ?? "").trim().toUpperCase();
  if (!AIRLINE_LOGO_CODES.has(key)) return null;
  return `https://images.kiwi.com/airlines/64x64/${key}.png`;
}

function allSegments(flight: ApiFlightOffer): ApiFlightSegment[] {
  return (flight.itineraries ?? []).flatMap((it) => it.segments ?? []);
}

export function operatingCarriers(flight: ApiFlightOffer): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const s of allSegments(flight)) {
    const name = getAirlineName(s.carrier_code);
    if (name && name !== "—" && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

export function multiCarrierSubtitle(flight: ApiFlightOffer): string | null {
  const names = operatingCarriers(flight);
  if (names.length <= 1) return null;
  return `Operated by ${names.join(" & ")}`;
}

export function stopsBadge(
  flight: ApiFlightOffer,
): { label: string; tone: "success" | "warning" } {
  // `stops` is the most stops on any known leg (API-normalized), so 0 means
  // nonstop both ways, unless the price covers a return the provider didn't
  // itemize: then only the outbound is known to be nonstop.
  const stops = flight.stops ?? 0;
  const itineraries = flight.itineraries ?? [];
  if (stops === 0) {
    const returnUnknown =
      flight.round_trip_total &&
      !itineraries.some((it) => it.direction === "return" && (it.segments?.length ?? 0) > 0);
    return { label: returnUnknown ? "NON-STOP OUT" : "NON-STOP", tone: "success" };
  }
  // The via airport comes from the leg the count describes: the one with the
  // most stops (outbound wins a tie).
  const worst = itineraries.reduce<(typeof itineraries)[number] | undefined>(
    (best, it) =>
      (it.segments?.length ?? 0) > 1 && (!best || (it.stops ?? 0) > (best.stops ?? 0)) ? it : best,
    undefined,
  );
  const via = worst?.segments?.[0]?.arrival_airport ?? null;
  const base = `${stops} STOP${stops > 1 ? "S" : ""}`;
  return { label: via ? `${base} · ${via}` : base, tone: "warning" };
}

export function layoverLabel(
  prevSeg: ApiFlightSegment,
  seg: ApiFlightSegment,
): string | null {
  const arr = prevSeg.arrival_time;
  const dep = seg.departure_time;
  if (!arr || !dep) return null;
  const diffMs = new Date(dep).getTime() - new Date(arr).getTime();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
  const dur = formatDuration(Math.round(diffMs / 60000));
  const code = prevSeg.arrival_airport ?? "—";
  const city = AIRPORT_CITIES[code.toUpperCase()];
  return city ? `${dur} layover in ${city} (${code})` : `${dur} layover in ${code}`;
}
