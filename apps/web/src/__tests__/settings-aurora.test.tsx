import { render, screen } from "@testing-library/react";
import SettingsPage from "@/app/trips/settings/page";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", email: "a@b.com", email_notifications_enabled: true },
    isLoading: false,
    refreshUser: jest.fn(),
  }),
}));
jest.mock("@/lib/api", () => ({
  api: {
    billing: { plan: () => Promise.reject(new Error("not asked")) },
    auth: { options: jest.fn().mockResolvedValue({ apple: false }) },
    users: { updatePreferences: jest.fn() },
  },
}));

describe("Settings (Aurora)", () => {
  it("shows the Email toggle (on), no SMS option, and no Trip members section", () => {
    render(<SettingsPage />);
    expect(screen.getByText("Notifications")).toBeInTheDocument();
    const email = screen.getByRole("switch", { name: /email/i });
    expect(email).toBeChecked();
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.queryByText(/sms/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/trip members/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/sharing/i)).not.toBeInTheDocument();
  });
});
