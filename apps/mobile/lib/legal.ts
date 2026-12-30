/**
 * Account deletion confirmation and the public support and legal pages, shared by the
 * settings screen. The pages themselves live on the web app
 * (apps/web/src/app/(legal)); mobile opens them in the browser.
 */

/** What the user must type before the delete button arms. Matches the web dialog. */
export const DELETE_CONFIRMATION = 'DELETE';

/** True once the typed text is the confirmation word (surrounding spaces ignored). */
export function isDeleteConfirmed(typed: string): boolean {
  return typed.trim() === DELETE_CONFIRMATION;
}

export type LegalPage = 'support' | 'privacy' | 'terms' | 'account-deletion';

export interface LegalLink {
  page: LegalPage;
  label: string;
  url: string;
}

const LEGAL_PAGES: readonly { page: LegalPage; label: string }[] = [
  { page: 'support', label: 'Support' },
  { page: 'privacy', label: 'Privacy policy' },
  { page: 'terms', label: 'Terms of service' },
  { page: 'account-deletion', label: 'How account deletion works' },
];

/** The support and legal pages as absolute URLs on the web origin. */
export function legalLinks(webUrl: string): LegalLink[] {
  return LEGAL_PAGES.map(({ page, label }) => ({ page, label, url: legalUrl(webUrl, page) }));
}

export function legalUrl(webUrl: string, page: LegalPage): string {
  return `${webUrl.replace(/\/+$/, '')}/${page}`;
}
