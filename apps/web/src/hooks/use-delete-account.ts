import { useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "../lib/api";
import { redirectTo } from "../lib/navigation";
import { markSignOut } from "../lib/sign-out-mark";
import { forgetForms } from "../lib/trip-form-store";

/** Deletes the signed-in account, then goes to `after`. */
export function useDeleteAccount(after: string): { deleting: boolean; remove: () => Promise<void> } {
  const [deleting, setDeleting] = useState(false);
  const remove = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await api.users.deleteAccount();
    } catch (error) {
      setDeleting(false);
      // A 503 says why: the subscription could not be cancelled.
      const reason = error instanceof ApiError && error.status === 503 ? error.detail : null;
      toast.error("Failed to delete account", {
        description: reason ?? "Nothing was deleted. Please try again.",
      });
      return;
    }
    markSignOut();
    forgetForms();
    // A full navigation drops every in-memory copy of the account. The API has
    // already cleared the auth cookies; ?signedout=1 keeps the middleware from
    // bouncing back to /trips if the browser somehow kept them.
    redirectTo(after);
  };
  return { deleting, remove };
}
