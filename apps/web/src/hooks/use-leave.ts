import { useState } from "react";
import { toast } from "sonner";
import { useAuth } from "../context/AuthContext";
import { api } from "../lib/api";

/** Signs out and clears the unfinished trip, here and on the server. The layout then leaves for the landing page. */
export function useLeave(): { leaving: boolean; leave: () => Promise<void> } {
  const { logout } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const leave = async () => {
    if (leaving) return;
    setLeaving(true);
    try {
      // Best effort: a draft nobody finishes ends by itself.
      const draft = await api.drafts.current().catch(() => null);
      if (draft) await api.drafts.discard(draft.trip_id).catch(() => undefined);
      await logout();
    } catch {
      setLeaving(false);
      toast.error("Couldn't sign you out", { description: "Please try again." });
    }
  };
  return { leaving, leave };
}
