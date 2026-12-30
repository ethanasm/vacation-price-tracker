import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SettingsPage from "@/app/trips/settings/page";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));

const mockUseAuth = jest.fn();
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => mockUseAuth(),
}));

const mockList = jest.fn();
const mockSet = jest.fn();
jest.mock("@/lib/api", () => ({
  api: {
    billing: { plan: () => Promise.reject(new Error("not asked")) },
    auth: { options: jest.fn().mockResolvedValue({ apple: false }) },
    users: { updatePreferences: jest.fn() },
    featureFlags: {
      list: (...args: unknown[]) => mockList(...args),
      set: (...args: unknown[]) => mockSet(...args),
    },
  },
}));

const mockRefreshFeatures = jest.fn().mockResolvedValue(undefined);
jest.mock("@/context/FeaturesContext", () => ({
  useFeatures: () => ({ multiCityTrips: true, ready: true, refresh: mockRefreshFeatures }),
}));

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

// The Users card has its own test (admin-users-card.test.tsx); here a marker
// shows whether the page mounts it, and for whom.
jest.mock("@/components/admin-users-card", () => ({
  AdminUsersCard: ({ currentUserId }: { currentUserId?: string }) => (
    <div data-testid="admin-users-card" data-current-user={currentUserId} />
  ),
}));

const FLAGS = [
  {
    name: "beta_optimizer",
    description: "Enable the flexible-date optimizer (beta).",
    enabled: false,
  },
  {
    name: "multi_city_trips",
    description: "Multi-city trips and per-flight picks.",
    enabled: true,
  },
  {
    name: "email_notifications",
    description: "Send daily price-drop email digests to users.",
    enabled: true,
  },
];

function authAs(isAdmin: boolean) {
  mockUseAuth.mockReturnValue({
    user: {
      id: "u1",
      email: "a@b.com",
      email_notifications_enabled: true,
      is_admin: isAdmin,
    },
    isLoading: false,
    refreshUser: jest.fn(),
  });
}

describe("Settings admin flags card", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockList.mockResolvedValue({ flags: FLAGS });
  });

  it("is hidden for non-admin users", () => {
    authAs(false);
    render(<SettingsPage />);
    expect(screen.queryByText("Admin")).not.toBeInTheDocument();
    expect(mockList).not.toHaveBeenCalled();
    expect(screen.queryByTestId("admin-users-card")).not.toBeInTheDocument();
  });

  it("mounts the Users card for admin users, with their own id", async () => {
    authAs(true);
    render(<SettingsPage />);
    expect(await screen.findByText("Admin")).toBeInTheDocument();
    expect(screen.getByTestId("admin-users-card")).toHaveAttribute("data-current-user", "u1");
  });

  it("lists flags with humanized labels for admin users", async () => {
    authAs(true);
    render(<SettingsPage />);
    expect(await screen.findByText("Admin")).toBeInTheDocument();
    expect(await screen.findByText("Beta optimizer")).toBeInTheDocument();
    const optimizer = screen.getByRole("switch", { name: "Beta optimizer flag" });
    expect(optimizer).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Email notifications flag" })).toBeChecked();
  });

  it("toggles a flag and reflects the server response", async () => {
    authAs(true);
    mockSet.mockResolvedValue({
      name: "beta_optimizer",
      description: FLAGS[0].description,
      enabled: true,
    });
    render(<SettingsPage />);

    const optimizer = await screen.findByRole("switch", { name: "Beta optimizer flag" });
    await userEvent.click(optimizer);

    expect(mockSet).toHaveBeenCalledWith("beta_optimizer", true);
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "Beta optimizer flag" })).toBeChecked(),
    );
  });

  it("shows an error state when the flag list fails to load", async () => {
    authAs(true);
    mockList.mockRejectedValue(new Error("403"));
    render(<SettingsPage />);
    expect(await screen.findByText(/failed to load feature flags/i)).toBeInTheDocument();
  });

  it("keeps prior state and toasts on a failed toggle", async () => {
    authAs(true);
    mockSet.mockRejectedValue(new Error("500"));
    render(<SettingsPage />);

    const optimizer = await screen.findByRole("switch", { name: "Beta optimizer flag" });
    await userEvent.click(optimizer);

    await waitFor(() => expect(mockSet).toHaveBeenCalled());
    expect(screen.getByRole("switch", { name: "Beta optimizer flag" })).not.toBeChecked();
  });
});

describe("Settings page scroll container", () => {
  it("wraps content in an internal scroll region (body is overflow:hidden)", () => {
    authAs(true);
    mockList.mockResolvedValue({ flags: FLAGS });
    render(<SettingsPage />);
    const region = screen.getByTestId("settings-scroll-region");
    expect(region).toHaveClass("overflow-y-auto", "flex-1", "min-h-0");
  });

  it("refreshes the client features after a toggle", async () => {
    authAs(true);
    mockSet.mockResolvedValue({ ...FLAGS[1], enabled: false });
    render(<SettingsPage />);
    await userEvent.click(await screen.findByRole("switch", { name: "Multi-city trips flag" }));
    expect(mockSet).toHaveBeenCalledWith("multi_city_trips", false);
    await waitFor(() => expect(mockRefreshFeatures).toHaveBeenCalled());
  });
});
