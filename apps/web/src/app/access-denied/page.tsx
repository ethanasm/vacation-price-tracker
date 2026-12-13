import Link from "next/link";
import { ArrowLeft, ShieldX } from "lucide-react";
import { Button } from "../../components/ui/button";
import { StatusScreen } from "../../components/status-screen";

const DENIED = {
  title: "Access denied",
  text: "This Google account isn't on the allowlist. If you think it should be, reach out to the owner.",
};

const FULL = {
  title: "Sign-ups are full",
  text: "Sign-ups are full right now. Try again later, or reach out to the owner.",
};

const NOT_APPROVED = {
  title: "Account not approved",
  text: "This account is waiting for approval or has been turned off. Reach out to the owner.",
};

/** Copy per `?reason=`; anything else is the allowlist denial. */
function copyFor(reason: unknown): { title: string; text: string } {
  if (reason === "full") return FULL;
  if (reason === "approval") return NOT_APPROVED;
  return DENIED;
}

/**
 * Shown when the OAuth callback refuses a sign-in instead of creating a
 * session. The api redirects here (`{FRONTEND_URL}/access-denied`) when the
 * account isn't on the AUTH_ALLOWED_EMAILS / AUTH_ALLOWED_DOMAINS allowlist,
 * with `?reason=full` when the sign-up seat cap is reached, and with
 * `?reason=approval` when the account is waiting for approval or was turned
 * off by an admin.
 */
export default async function AccessDeniedPage({
  searchParams,
}: {
  searchParams?: Promise<{ reason?: string | string[] }>;
}) {
  const copy = copyFor((await searchParams)?.reason);

  return (
    <main>
      <StatusScreen
        icon={ShieldX}
        tone="stop"
        fill="screen"
        title={copy.title}
        text={copy.text}
        actions={
          <Button asChild variant="outline">
            <Link href="/">
              <ArrowLeft size={20} aria-hidden="true" />
              Back to sign in
            </Link>
          </Button>
        }
      />
    </main>
  );
}
