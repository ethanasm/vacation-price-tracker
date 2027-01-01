/**
 * Someone sent here by the Pinpoints iPhone app can't pay on the website: on an iPhone, VPT is sold in its own app.
 * The link says so (`from=pinpoints_ios`), and the middleware keeps it in a cookie through sign-in and redirects.
 * It only decides what is offered, never what someone may open.
 */
export const ARRIVAL_COOKIE = "vpt_arrival";
export const FROM_IPHONE = "pinpoints_ios";
/** As long as a draft from Pinpoints is kept. */
export const ARRIVAL_SECONDS = 30 * 60;

export function cameFromIphone(): boolean {
  return document.cookie.split("; ").includes(`${ARRIVAL_COOKIE}=${FROM_IPHONE}`);
}
