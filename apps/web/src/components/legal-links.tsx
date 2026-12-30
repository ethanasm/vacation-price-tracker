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
    </nav>
  );
}
