import Link from "next/link";
import { ArrowLeft, ShieldX } from "lucide-react";
import { Button } from "../../components/ui/button";
import { StatusScreen } from "../../components/status-screen";

const DENIED = {
  title: "Access denied",
  text: "This account isn't on the allowlist. If you already have an account, sign in the way you did the first time. Otherwise, reach out to the owner.",
};

const FULL = {
  title: "Sign-ups are full",
  text: "Sign-ups are full right now. If you already have an account, sign in the way you did the first time. Otherwise, try again later or reach out to the owner.",
};

const NOT_APPROVED = {
  title: "Account not approved",
  text: "This account is waiting for approval or has been turned off. Reach out to the owner.",
};

const IN_USE = {
  title: "That account uses another sign-in",
  text: "An account with this email address already uses a different sign-in. Go back and sign in the way you did the first time.",
};

/** Copy per `?reason=`; anything else is the allowlist denial. */
function copyFor(reason: unknown): { title: string; text: string } {
  if (reason === "full") return FULL;
  if (reason === "approval") return NOT_APPROVED;
  if (reason === "in-use") return IN_USE;
  return DENIED;
}

/**
 * Shown when the OAuth callback refuses a sign-in instead of creating a
 * session. The api redirects here (`{FRONTEND_URL}/access-denied`) when the
 * account isn't on the AUTH_ALLOWED_EMAILS / AUTH_ALLOWED_DOMAINS allowlist,
 * with `?reason=full` when the sign-up seat cap is reached, and with
 * `?reason=approval` when the account is waiting for approval or was turned
 * off by an admin, and with `?reason=in-use` when the email belongs to an account
 * that a different Google or Apple sign-in opens.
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
