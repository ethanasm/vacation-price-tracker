import { useState } from "react";
import { toast } from "sonner";
import { useAuth } from "../context/AuthContext";
import { api } from "../lib/api";
import { clearDraft } from "../lib/clear-draft";

/** Signs out and clears the unfinished trip, here and on the server. The layout then leaves for the landing page. */
export function useLeave(): { leaving: boolean; leave: () => Promise<void> } {
  const { user, logout } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const leave = async () => {
    if (leaving) return;
    setLeaving(true);
    try {
      // A locked account can't reach its drafts.
      if (!user?.locked) await clearDraft(api.drafts);
      await logout();
    } catch {
      setLeaving(false);
      toast.error("Couldn't sign you out", { description: "Please try again." });
    }
  };
  return { leaving, leave };
}
