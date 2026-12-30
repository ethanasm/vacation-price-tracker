"use client";

import { useEffect } from "react";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import { useAppleSignIn } from "../../hooks/use-apple-sign-in";
import type { User } from "../../lib/api";
import { PROVIDER_NAMES, PROVIDERS, type SignInProvider } from "../../lib/sign-in";
import { ProviderButton, ProviderMark } from "../provider-button";
import { Panel } from "../ui/panel";
import { Pictogram } from "../ui/pictogram";

function isProvider(value: string | null): value is SignInProvider {
  return PROVIDERS.some((provider) => provider === value);
}

/** What the API's `?connected=` or `?error=` on the way back from Google or Apple says. */
function announce(params: URLSearchParams): void {
  const connected = params.get("connected");
  const error = params.get("error");
  if (isProvider(connected)) {
    toast.success(`${PROVIDER_NAMES[connected]} connected`, {
      description: "Either sign-in now opens this account.",
    });
  } else if (error === "google_in_use" || error === "apple_in_use") {
    const name = error === "google_in_use" ? "Google" : "Apple";
    toast.error(`${name} was not connected`, {
      description: `That ${name} sign-in has its own Price Tracker account, or this account already uses another one. To move it here, sign in to the other account and delete it first.`,
    });
  } else if (error) {
    toast.error("The sign-in was not connected", { description: "Please try again." });
  }
}

/** The ways into this account, and a button for the one that is missing. */
export function SignInPanel({ user }: Readonly<{ user: User }>) {
  const apple = useAppleSignIn();
  const methods = user.sign_in_methods ?? [];

  useEffect(() => {
    const { pathname, search } = globalThis.location;
    const params = new URLSearchParams(search);
    if (!params.has("connected") && !params.has("error")) return;
    announce(params);
    // A reload must not say it again.
    globalThis.history.replaceState(null, "", pathname);
  }, []);

  if (!apple) return null;
  return (
    <Panel className="mt-3">
      <h2 className="mb-3 flex items-center gap-2.5 text-lg font-extrabold">
        <Pictogram icon={KeyRound} size="sm" tone="mute" />
        Sign-in
      </h2>
      <p className="mb-3 text-[var(--wf-muted)]">
        Connect both so that either one opens this account, on the website and in the app.
      </p>
      <ul className="grid gap-3">
        {PROVIDERS.map((provider) => (
          <li key={provider} className="flex min-h-11 items-center justify-between gap-4">
            <span className="flex items-center gap-2.5 font-bold">
              <ProviderMark provider={provider} />
              {PROVIDER_NAMES[provider]}
            </span>
            {methods.includes(provider) ? (
              <span className="text-[var(--wf-muted)]">Connected</span>
            ) : (
              <ProviderButton provider={provider} purpose="connect">
                Connect {PROVIDER_NAMES[provider]}
              </ProviderButton>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
