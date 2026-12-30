import type { NewAccountInfo } from "./api";

export type SignInProvider = NewAccountInfo["provider"];

const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "https://localhost:8000";

export const PROVIDER_NAMES: Record<SignInProvider, string> = { google: "Google", apple: "Apple" };

export const PROVIDERS = ["google", "apple"] as const satisfies readonly SignInProvider[];

/**
 * Where a sign-in button goes. `connect` adds the provider to the signed-in
 * account; `join` signs in to an account and connects the sign-in that had none.
 */
export function signInUrl(provider: SignInProvider, purpose?: "connect" | "join"): string {
  const url = `${API_BASE}/v1/auth/${provider}/start`;
  return purpose ? `${url}?${purpose}=true` : url;
}
