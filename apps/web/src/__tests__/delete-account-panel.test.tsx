import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { DELETE_CONFIRMATION, DeleteAccountPanel } from "../components/settings/delete-account-panel";
import { ApiError, api } from "../lib/api";

const mockRedirectTo = jest.fn();
jest.mock("../lib/navigation", () => ({
  redirectTo: (url: string) => mockRedirectTo(url),
}));

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

jest.mock("../lib/api", () => ({
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public detail: string,
    ) {
      super(message);
    }
  },
  api: { users: { deleteAccount: jest.fn() } },
}));

const mockDelete = api.users.deleteAccount as jest.Mock;

async function openDialog() {
  const user = userEvent.setup();
  render(<DeleteAccountPanel />);
  await user.click(screen.getByRole("button", { name: "Delete account" }));
  const dialog = await screen.findByRole("alertdialog");
  return { user, dialog };
}

function confirmButton() {
  // Inside the dialog the panel's own trigger is hidden from the a11y tree.
  return screen.getByRole("button", { name: /^(Delete account|Deleting…)$/ });
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
});

it("explains the deletion and links to the public explainer", () => {
  render(<DeleteAccountPanel />);
  expect(screen.getByRole("heading", { name: "Delete account" })).toBeInTheDocument();
  expect(screen.getByText(/This cannot be undone/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "What gets deleted" })).toHaveAttribute("href", "/account-deletion");
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});

it("keeps the delete button disarmed until the confirmation word is typed", async () => {
  const { user } = await openDialog();
  expect(confirmButton()).toBeDisabled();

  const input = screen.getByLabelText(`Type ${DELETE_CONFIRMATION} to confirm`);
  await user.type(input, "delete");
  expect(confirmButton()).toBeDisabled();

  await user.clear(input);
  await user.type(input, DELETE_CONFIRMATION);
  expect(confirmButton()).toBeEnabled();
  expect(mockDelete).not.toHaveBeenCalled();
});

it("deletes the account and leaves for the sign-in page", async () => {
  mockDelete.mockResolvedValue(undefined);
  const { user } = await openDialog();

  await user.type(screen.getByLabelText(/to confirm/), DELETE_CONFIRMATION);
  await user.click(confirmButton());

  await waitFor(() => expect(mockRedirectTo).toHaveBeenCalledWith("/?signedout=1"));
  expect(mockDelete).toHaveBeenCalledTimes(1);
  expect(toast.error).not.toHaveBeenCalled();
  // Clears the other open tabs.
  expect(localStorage.getItem("vpt:signed-out")).not.toBeNull();
});

it("stays put and reports a failure, so the user can retry", async () => {
  mockDelete.mockRejectedValue(new Error("boom"));
  const { user } = await openDialog();

  await user.type(screen.getByLabelText(/to confirm/), DELETE_CONFIRMATION);
  await user.click(confirmButton());

  await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to delete account", expect.anything()));
  expect(mockRedirectTo).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  expect(confirmButton()).toBeEnabled();
  expect(localStorage.getItem("vpt:signed-out")).toBeNull();
});

it("ignores a second submit while the first is in flight", async () => {
  let finish: () => void = () => undefined;
  mockDelete.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  const { user } = await openDialog();

  await user.type(screen.getByLabelText(/to confirm/), DELETE_CONFIRMATION);
  await user.click(confirmButton());
  expect(confirmButton()).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();

  finish();
  await waitFor(() => expect(mockRedirectTo).toHaveBeenCalled());
  expect(mockDelete).toHaveBeenCalledTimes(1);
});

it("clears the typed word when the dialog is cancelled", async () => {
  const { user } = await openDialog();
  await user.type(screen.getByLabelText(/to confirm/), DELETE_CONFIRMATION);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

  await user.click(screen.getByRole("button", { name: "Delete account" }));
  await screen.findByRole("alertdialog");
  expect(screen.getByLabelText(/to confirm/)).toHaveValue("");
});

it("says why when the subscription could not be cancelled", async () => {
  mockDelete.mockRejectedValue(new ApiError(503, "Unavailable", "Your subscription couldn't be cancelled, so nothing was deleted."));
  const { user } = await openDialog();
  await user.type(screen.getByLabelText(/to confirm/), DELETE_CONFIRMATION);
  await user.click(confirmButton());
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("Failed to delete account", {
      description: "Your subscription couldn't be cancelled, so nothing was deleted.",
    }),
  );
});
