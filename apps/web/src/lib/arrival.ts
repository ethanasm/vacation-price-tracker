/**
 * Someone sent here by the Pinpoints iPhone app can't pay on the website: on an iPhone, VPT is sold in its own app.
 * The link says so (`from=pinpoints_ios`), and the tab remembers it, through sign-in and back, until it is closed or
 * opens a link from the Pinpoints website. Never a cookie: a link opened in another tab would change this one's offer.
 * It only decides what is offered, never what someone may open.
 */
const KEY = "vpt-arrival";
const FROM_IPHONE = "pinpoints_ios";
/** Our own links use `from` too (`from=billing`), and say nothing about where someone came from. */
const SOURCES = new Set([FROM_IPHONE, "pinpoints"]);

/** What else a Pinpoints link may say: the route it was made from. `lib/pinpoints.ts` reads it. */
export const ROUTE_FIELDS = [
  "type", "origin", "dest", "nonstop", "airline", "alliance", "month", "name",
  "hotel_city", "hotel_name", "hotel_program", "return_to",
] as const; // prettier-ignore

/** What this page load said, the newest word there is. All there is in a browser that refuses storage. */
let noted: string | null = null;

export function arrivalIn(search: URLSearchParams): string | null {
  const from = search.get("from");
  return from && SOURCES.has(from) ? from : null;
}

export function noteArrival(): void {
  const from = arrivalIn(new URLSearchParams(window.location.search));
  if (!from) return;
  noted = from;
  try {
    sessionStorage.setItem(KEY, from);
  } catch {
    // Kept in `noted`.
  }
}

export function cameFromIphone(): boolean {
  if (noted) return noted === FROM_IPHONE;
  try {
    return sessionStorage.getItem(KEY) === FROM_IPHONE;
  } catch {
    return false;
  }
}
