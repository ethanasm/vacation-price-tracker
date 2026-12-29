import type { Metadata } from "next";
import Link from "next/link";
import { MapPinOff } from "lucide-react";
import { Button } from "../components/ui/button";
import { StatusScreen } from "../components/status-screen";

export const metadata: Metadata = {
  title: "Page not found · Vacation Price Tracker",
};

/** Any address with no page. "/" sends signed-in visitors on to their trips. */
export default function NotFound() {
  return (
    <main>
      <StatusScreen
        icon={MapPinOff}
        tone="mute"
        title="Page not found"
        text="There's nothing at this address. The link may be old or mistyped."
        actions={
          <Button asChild>
            <Link href="/">Go home</Link>
          </Button>
        }
      />
    </main>
  );
}
