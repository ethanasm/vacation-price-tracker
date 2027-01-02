"use client";

import { useState } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Panel } from "../ui/panel";
import { Pictogram } from "../ui/pictogram";
import { ApiError, api } from "../../lib/api";
import { markSignOut } from "../../lib/sign-out-mark";
import { forgetForms } from "../../lib/trip-form-store";
import { deletionNote, type Plan } from "../../lib/plan";
import { redirectTo } from "../../lib/navigation";

/** What the user must type before the delete button arms. */
export const DELETE_CONFIRMATION = "DELETE";

/**
 * Settings "Delete account" control. Deleting is permanent, so the dialog only
 * arms its button once the user has typed the confirmation word.
 */
export function DeleteAccountPanel({
  plan = null,
  planFailed = false,
}: Readonly<{ plan?: Plan | null; planFailed?: boolean }>) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const note = deletionNote(plan, planFailed);
  const armed = typed.trim() === DELETE_CONFIRMATION;

  const handleOpenChange = (next: boolean) => {
    if (deleting) return;
    setOpen(next);
    if (!next) setTyped("");
  };

  const handleDelete = async () => {
    if (!armed || deleting) return;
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
    redirectTo("/?signedout=1");
  };

  return (
    <Panel className="mt-3">
      <h2 className="mb-3 flex items-center gap-2.5 text-lg font-extrabold">
        <Pictogram icon={Trash2} size="sm" tone="stop" />
        Delete account
      </h2>
      <p className="mb-4 text-[var(--wf-muted)]">
        Permanently delete your account, your trips and their price history,
        and your chat conversations. This cannot be undone.{" "}
        <Link href="/account-deletion" className="underline">
          What gets deleted
        </Link>
      </p>
      <Button variant="destructive" onClick={() => setOpen(true)}>
        Delete account
      </Button>

      <AlertDialog open={open} onOpenChange={handleOpenChange}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete your account?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes your account, every trip and its price
              history, and your chat conversations, and signs you out on every
              device. There is no undo.{note ? ` ${note}` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="delete-account-confirmation">
              Type {DELETE_CONFIRMATION} to confirm
            </Label>
            <Input
              id="delete-account-confirmation"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              disabled={deleting}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive-solid"
              onClick={handleDelete}
              disabled={!armed || deleting}
            >
              {deleting ? "Deleting…" : "Delete account"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Panel>
  );
}
