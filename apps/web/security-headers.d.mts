export interface SecurityHeaderOptions {
  apiUrl?: string;
  isDev?: boolean;
}

export function contentSecurityPolicy(options: SecurityHeaderOptions): string;
export function securityHeaders(options: SecurityHeaderOptions): { key: string; value: string }[];
