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
    users: { updatePreferences: jest.fn(), deleteAccount: jest.fn() },
    featureFlags: { list: jest.fn(), set: jest.fn() },
    appSettings: { list: jest.fn(), set: jest.fn() },
  },
}));

const mockUpdate = api.users.updatePreferences as jest.Mock;
const mockFlagList = api.featureFlags.list as jest.Mock;
const mockFlagSet = api.featureFlags.set as jest.Mock;
const mockSettingList = api.appSettings.list as jest.Mock;
const mockSettingSet = api.appSettings.set as jest.Mock;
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

const PROVIDER = {
  name: "flight_provider",
  value: "kiwi",
  allowed_values: ["skiplagged", "kiwi", "fast_flights"],
  description: "Which source the daily check uses.",
};
const FLAG = { name: "beta_optimizer", enabled: true, description: "Optimizer beta." };

function mockAdminData() {
  mockFlagList.mockResolvedValue({ flags: [FLAG] });
  mockSettingList.mockResolvedValue({ settings: [PROVIDER] });
}

it("hides the admin card from non-admins", () => {
  mockUser(true);
  render(<SettingsPage />);
  expect(screen.queryByText("Admin")).not.toBeInTheDocument();
  expect(mockFlagList).not.toHaveBeenCalled();
});

it("shows the provider as a three-option group and each flag as a switch", async () => {
  mockUser(true, true);
  mockAdminData();
  render(<SettingsPage />);

  const group = await screen.findByRole("radiogroup", { name: "Flight provider" });
  expect(within(group).getAllByRole("radio")).toHaveLength(3);
  expect(within(group).getByRole("radio", { name: "Kiwi" })).toBeChecked();
  expect(screen.getByRole("switch", { name: /beta optimizer flag/i })).toBeChecked();
});

it("changes the flight provider and toasts", async () => {
  const user = userEvent.setup();
  mockUser(true, true);
  mockAdminData();
  mockSettingSet.mockResolvedValue({ ...PROVIDER, value: "fast_flights" });
  render(<SettingsPage />);

  await user.click(await screen.findByRole("radio", { name: "Fast Flights" }));

  await waitFor(() => {
    expect(mockSettingSet).toHaveBeenCalledWith("flight_provider", "fast_flights");
  });
  expect(toast.success).toHaveBeenCalledWith("Flight provider set to Fast Flights");
  expect(await screen.findByRole("radio", { name: "Fast Flights" })).toBeChecked();
});

it("ignores a click on the selected provider", async () => {
  const user = userEvent.setup();
  mockUser(true, true);
  mockAdminData();
  render(<SettingsPage />);

  await user.click(await screen.findByRole("radio", { name: "Kiwi" }));
  expect(mockSettingSet).not.toHaveBeenCalled();
});

it("toasts an error when the provider update fails", async () => {
  const user = userEvent.setup();
  mockUser(true, true);
  mockAdminData();
  mockSettingSet.mockRejectedValueOnce(new Error("boom"));
  render(<SettingsPage />);

  await user.click(await screen.findByRole("radio", { name: "Skiplagged" }));
  await waitFor(() => {
    expect(toast.error).toHaveBeenCalledWith("Failed to update setting", expect.anything());
  });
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
  mockSettingList.mockResolvedValue({ settings: [] });
  render(<SettingsPage />);

  expect(screen.getByText("Loading flags…")).toBeInTheDocument();
  expect(await screen.findByText("Failed to load feature flags.")).toBeInTheDocument();
});

it("offers account deletion and the legal pages to every user", () => {
  mockUser(true);
  render(<SettingsPage />);
  expect(screen.getByRole("button", { name: "Delete account" })).toBeInTheDocument();
  const legal = screen.getByRole("navigation", { name: "Legal" });
  expect(within(legal).getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
  expect(within(legal).getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
});
