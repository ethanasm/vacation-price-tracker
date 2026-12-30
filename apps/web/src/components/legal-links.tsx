import Link from "next/link";
import { cn } from "../lib/utils";

export const LEGAL_LINKS = [
  { href: "/support", label: "Support" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/account-deletion", label: "Delete account" },
] as const;

/** The public support and legal pages, as a row of links that takes the colour around it. */
export function LegalLinks({ className }: Readonly<{ className?: string }>) {
  return (
    <nav
      aria-label="Help and legal"
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-semibold", className)}
    >
      {LEGAL_LINKS.map(({ href, label }) => (
        <Link key={href} href={href} className="underline underline-offset-4">
          {label}
        </Link>
      ))}
      {/* Logo.dev's free plan requires this link on a page anyone can open. */}
      <a href="https://logo.dev" className="underline underline-offset-4">
        Logos provided by Logo.dev
      </a>
    </nav>
  );
}

/** Beside every button that can create an account, so it is read before anything is stored. */
export function SignUpTerms({ className }: Readonly<{ className?: string }>) {
  return (
    <p className={className}>
      By continuing you agree to the{" "}
      <Link href="/terms" className="underline">
        terms
      </Link>
      . The{" "}
      <Link href="/privacy" className="underline">
        privacy policy
      </Link>{" "}
      says what we store and why.
    </p>
  );
}
