import type { NewAccountInfo } from "./api";

export type SignInProvider = NewAccountInfo["provider"];

const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "https://localhost:8000";

export const PROVIDER_NAMES: Record<SignInProvider, string> = { google: "Google", apple: "Apple" };

/** Where a sign-in button goes. */
export function signInUrl(provider: SignInProvider): string {
  return `${API_BASE}/v1/auth/${provider}/start`;
}
