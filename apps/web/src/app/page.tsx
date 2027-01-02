import type { SignInOptions } from "../hooks/use-sign-in-options";
import { ROUTE_FIELDS } from "../lib/arrival";
import HomePage from "./home-page";

// Asked on every visit: a saved answer would show the old page once after a switch changes.
export const dynamic = "force-dynamic";

const WAIT_MS = 1_000;

/** What the API has for someone who isn't signed in, or null when it can't say in time: then the browser asks. */
async function signInOptions(): Promise<SignInOptions | null> {
  const api = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "");
  if (!api) return null;
  try {
    const answer = await fetch(`${api}/v1/auth/options`, { cache: "no-store", signal: AbortSignal.timeout(WAIT_MS) });
    if (!answer.ok) return null;
    const body = (await answer.json()) as { apple?: boolean; journeys_v2?: boolean };
    return { apple: body.apple === true, journeysV2: body.journeys_v2 === true };
  } catch {
    return null;
  }
}

export default async function Page({ searchParams }: Readonly<{ searchParams: Promise<Record<string, unknown>> }>) {
  const query = await searchParams;
  // Only the browser can read a Pinpoints route or end a deletion. The plain page would flash by first.
  const held = "deleted" in query || ROUTE_FIELDS.some((field) => field in query);
  return <HomePage options={await signInOptions()} held={held} />;
}
