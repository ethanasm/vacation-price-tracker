import { render, waitFor } from "@testing-library/react";
import SettingsPage from "@/app/trips/settings/page";
import { api } from "@/lib/api";

jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockRefreshUser = jest.fn();
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", email: "a@b.com", email_notifications_enabled: true },
    isLoading: false,
    refreshUser: mockRefreshUser,
  }),
}));

const plan = jest.spyOn(api.billing, "plan");
const refresh = jest.spyOn(api.billing, "refresh");

beforeEach(() => {
  jest.clearAllMocks();
  plan.mockRejectedValue(new Error("not asked"));
  refresh.mockResolvedValue(undefined);
  jest.spyOn(api.auth, "options").mockResolvedValue({ apple: false } as Awaited<ReturnType<typeof api.auth.options>>);
});

function open(query: string) {
  globalThis.history.replaceState(null, "", `/trips/settings${query}`);
  render(<SettingsPage />);
}

it("reads the subscription again on the way back from Stripe, once", async () => {
  open("?from=billing");
  await waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(mockRefreshUser).toHaveBeenCalledTimes(1);
  expect(globalThis.location.search).toBe("");
});

it("loads what was saved when only one store answered", async () => {
  refresh.mockRejectedValue(new Error("down"));
  open("?from=billing");
  await waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
  expect(mockRefreshUser).toHaveBeenCalledTimes(1);
});

it("doesn't ask on an ordinary visit", async () => {
  open("");
  await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
  expect(refresh).not.toHaveBeenCalled();
});
