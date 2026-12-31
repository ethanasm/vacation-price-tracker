export type SignInProvider = "google" | "apple";

const API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "https://localhost:8000";

/** Where a sign-in button goes. */
export function signInUrl(provider: SignInProvider): string {
  return `${API_BASE}/v1/auth/${provider}/start`;
}
