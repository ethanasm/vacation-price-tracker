import Link from "next/link";
import { ArrowLeft, ShieldX } from "lucide-react";
import { Button } from "../../components/ui/button";
import { StatusScreen } from "../../components/status-screen";

/**
 * Shown when the OAuth callback rejects a sign-in that isn't on the
 * AUTH_ALLOWED_EMAILS / AUTH_ALLOWED_DOMAINS allowlist. The api redirects here
 * (`{FRONTEND_URL}/access-denied`) instead of creating a session.
 */
export default function AccessDeniedPage() {
  return (
    <main>
      <StatusScreen
        icon={ShieldX}
        tone="stop"
        fill="screen"
        title="Access denied"
        text="This Google account isn't on the allowlist. If you think it should be, reach out to the owner."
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
