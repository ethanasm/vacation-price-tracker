import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { redirectTo } from "../lib/navigation";
import { usePageRestored } from "./use-page-restored";

/** Opens Stripe's page for changing the card and cancelling. */
export function useBillingPortal(): { opening: boolean; openPortal: () => Promise<void> } {
  const [opening, setOpening] = useState(false);
  usePageRestored(() => setOpening(false));

  const openPortal = async () => {
    setOpening(true);
    try {
      redirectTo(await api.billing.portal());
    } catch {
      setOpening(false);
      toast.error("The billing page didn't open", { description: "Please try again in a minute." });
    }
  };
  return { opening, openPortal };
}
