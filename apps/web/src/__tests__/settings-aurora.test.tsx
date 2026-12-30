import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SettingsPage from "@/app/trips/settings/page";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockSetAiSharing = jest.fn();
const mockToastError = jest.fn();
jest.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => mockToastError(...args), success: jest.fn() } }));
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", email: "a@b.com", email_notifications_enabled: true },
    isLoading: false,
    refreshUser: jest.fn(),
    setAiSharing: (allowed: boolean) => mockSetAiSharing(allowed),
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
    expect(screen.getAllByRole("switch")).toHaveLength(2);
    expect(screen.queryByText(/sms/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/trip members/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/sharing/i)).not.toBeInTheDocument();
  });

  it("shows the AI assistant off until it is allowed, says who gets the data, and saves the change", async () => {
    render(<SettingsPage />);
    const ai = screen.getByRole("switch", { name: "AI assistant" });
    expect(ai).not.toBeChecked();
    expect(screen.getByText(/Groq.*Langfuse/)).toBeInTheDocument();
    mockSetAiSharing.mockResolvedValueOnce(undefined);
    await userEvent.click(ai);
    expect(mockSetAiSharing).toHaveBeenCalledWith(true);
    expect(mockToastError).not.toHaveBeenCalled();

    mockSetAiSharing.mockRejectedValueOnce(new Error("offline"));
    await waitFor(() => expect(ai).toBeEnabled());
    await userEvent.click(ai);
    await waitFor(() => expect(mockToastError).toHaveBeenCalledTimes(1));
  });
});
