/**
 * Deployment-specific values for the public legal pages.
 *
 * The contact address and governing law belong to whoever runs a deployment,
 * and this repository is public, so neither is written into the source. Set
 * LEGAL_CONTACT_EMAIL and LEGAL_GOVERNING_LAW in the web app's environment
 * (infra/docker-compose.prod.yml passes them through from .env.prod). The
 * pages read them per request, so changing one needs a restart, not a rebuild.
 * Unset, the pages show the placeholders below.
 */

/** Shown until LEGAL_CONTACT_EMAIL is set. example.com is reserved and receives no mail. */
export const LEGAL_CONTACT_PLACEHOLDER = "privacy@example.com";

/** Shown until LEGAL_GOVERNING_LAW is set. */
export const LEGAL_GOVERNING_LAW_PLACEHOLDER = "the place where the operator of this service lives";

/** Date the legal pages were last changed. Bump it when their content changes. */
export const LEGAL_LAST_UPDATED = "2026-12-12";

export function legalContactEmail(): string {
  return process.env.LEGAL_CONTACT_EMAIL?.trim() || LEGAL_CONTACT_PLACEHOLDER;
}

export function legalGoverningLaw(): string {
  return process.env.LEGAL_GOVERNING_LAW?.trim() || LEGAL_GOVERNING_LAW_PLACEHOLDER;
}
