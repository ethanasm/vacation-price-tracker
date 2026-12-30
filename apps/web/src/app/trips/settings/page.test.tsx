import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import SettingsPage from "./page";
import { api } from "../../../lib/api";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockUseAuth = jest.fn();
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => mockUseAuth(),
}));

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

// The Users card has its own test (admin-users-card.test.tsx).
jest.mock("../../../components/admin-users-card", () => ({ AdminUsersCard: () => null }));

jest.mock("../../../lib/api", () => ({
  api: {
    billing: { plan: () => Promise.reject(new Error("not asked")) },
    auth: { options: jest.fn().mockResolvedValue({ apple: false }) },
    users: { updatePreferences: jest.fn(), deleteAccount: jest.fn() },
    featureFlags: { list: jest.fn(), set: jest.fn() },
  },
}));

const mockUpdate = api.users.updatePreferences as jest.Mock;
const mockFlagList = api.featureFlags.list as jest.Mock;
const mockFlagSet = api.featureFlags.set as jest.Mock;
const mockRefreshUser = jest.fn();

function mockUser(emailEnabled: boolean, isAdmin = false) {
  mockUseAuth.mockReturnValue({
    user: {
      id: "1",
      email: "a@b.com",
      email_notifications_enabled: emailEnabled,
      is_admin: isAdmin,
    },
    isLoading: false,
    refreshUser: mockRefreshUser,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdate.mockResolvedValue({
    id: "1",
    email: "a@b.com",
    email_notifications_enabled: false,
  });
});

it("reflects the current preference state", () => {
  mockUser(true);
  render(<SettingsPage />);
  expect(screen.getByRole("switch", { name: /email notifications/i })).toBeChecked();
});

it("disables the toggle and shows a loading shell while auth loads", () => {
  mockUseAuth.mockReturnValue({ user: null, isLoading: true, refreshUser: mockRefreshUser });
  render(<SettingsPage />);
  expect(screen.queryByRole("switch")).not.toBeInTheDocument();
});

it("calls the API and shows a success toast when toggled off", async () => {
  const user = userEvent.setup();
  mockUser(true);
  render(<SettingsPage />);

  await user.click(screen.getByRole("switch", { name: /email notifications/i }));

  await waitFor(() => {
    expect(mockUpdate).toHaveBeenCalledWith(false);
  });
  expect(mockRefreshUser).toHaveBeenCalled();
  expect(toast.success).toHaveBeenCalled();
});

it("shows an error toast when the update fails", async () => {
  const user = userEvent.setup();
  mockUser(false);
  mockUpdate.mockRejectedValueOnce(new Error("boom"));
  render(<SettingsPage />);

  await user.click(screen.getByRole("switch", { name: /email notifications/i }));

  await waitFor(() => {
    expect(toast.error).toHaveBeenCalled();
  });
});

it("navigates back to the dashboard", async () => {
  const user = userEvent.setup();
  mockUser(true);
  render(<SettingsPage />);

  await user.click(screen.getByRole("button", { name: /back/i }));
  expect(mockPush).toHaveBeenCalledWith("/trips");
});

const FLAG = { name: "beta_optimizer", enabled: true, description: "Optimizer beta." };

function mockAdminData() {
  mockFlagList.mockResolvedValue({ flags: [FLAG] });
}

it("hides the admin card from non-admins", () => {
  mockUser(true);
  render(<SettingsPage />);
  expect(screen.queryByText("Admin")).not.toBeInTheDocument();
  expect(mockFlagList).not.toHaveBeenCalled();
});

it("toggles a flag and toasts, and toasts an error on failure", async () => {
  const user = userEvent.setup();
  mockUser(true, true);
  mockAdminData();
  mockFlagSet.mockResolvedValueOnce({ ...FLAG, enabled: false });
  render(<SettingsPage />);

  const flagSwitch = await screen.findByRole("switch", { name: /beta optimizer flag/i });
  await user.click(flagSwitch);
  await waitFor(() => {
    expect(mockFlagSet).toHaveBeenCalledWith("beta_optimizer", false);
  });
  expect(toast.success).toHaveBeenCalledWith("Beta optimizer disabled");

  mockFlagSet.mockRejectedValueOnce(new Error("boom"));
  await user.click(screen.getByRole("switch", { name: /beta optimizer flag/i }));
  await waitFor(() => {
    expect(toast.error).toHaveBeenCalledWith("Failed to update flag", expect.anything());
  });
});

it("shows a loading note, then a failure note, for the admin card", async () => {
  mockUser(true, true);
  mockFlagList.mockRejectedValue(new Error("down"));
  render(<SettingsPage />);

  expect(screen.getByText("Loading flags…")).toBeInTheDocument();
  expect(await screen.findByText("Failed to load feature flags.")).toBeInTheDocument();
});

it("offers account deletion and the legal pages to every user", () => {
  mockUser(true);
  render(<SettingsPage />);
  expect(screen.getByRole("button", { name: "Delete account" })).toBeInTheDocument();
  const legal = screen.getByRole("navigation", { name: "Help and legal" });
  expect(within(legal).getByRole("link", { name: "Support" })).toHaveAttribute("href", "/support");
  expect(within(legal).getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
  expect(within(legal).getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
});
