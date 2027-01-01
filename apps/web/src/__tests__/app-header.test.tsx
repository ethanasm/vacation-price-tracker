import { toast } from "sonner";
import fs from "node:fs";
import path from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppHeader } from "../components/shell/app-header";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
}));

const mockLogout = jest.fn();
const mockUseAuth = jest.fn();
jest.mock("../context/AuthContext", () => ({
  useAuth: () => mockUseAuth(),
}));

const mockSetMode = jest.fn();
let mockMode = "system";
jest.mock("../context/ThemeContext", () => ({
  useTheme: () => ({ mode: mockMode, theme: "light", setMode: mockSetMode }),
}));

function signedIn(email = "test.user@example.com") {
  mockUseAuth.mockReturnValue({
    user: { id: "1", email },
    isLoading: false,
    logout: mockLogout,
  });
}

describe("AppHeader", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMode = "system";
    mockLogout.mockResolvedValue(undefined);
  });

  it("names the theme button after the current mode", async () => {
    signedIn();
    render(<AppHeader />);
    expect(await screen.findByRole("button", { name: "Theme: Auto" })).toBeInTheDocument();
  });

  it.each([
    ["light", "Theme: Light"],
    ["dark", "Theme: Dark"],
  ])("labels %s mode", async (mode, name) => {
    mockMode = mode;
    signedIn();
    render(<AppHeader />);
    expect(await screen.findByRole("button", { name })).toBeInTheDocument();
  });

  it("lists Light, Dark and Auto and marks the current one", async () => {
    const user = userEvent.setup();
    signedIn();
    render(<AppHeader />);
    await user.click(await screen.findByRole("button", { name: /theme:/i }));
    const light = await screen.findByRole("menuitemradio", { name: "Light" });
    const dark = screen.getByRole("menuitemradio", { name: "Dark" });
    const auto = screen.getByRole("menuitemradio", { name: "Auto" });
    expect(light).toHaveAttribute("aria-checked", "false");
    expect(dark).toHaveAttribute("aria-checked", "false");
    expect(auto).toHaveAttribute("aria-checked", "true");
  });

  it("sets the mode when an option is chosen (Auto maps to system)", async () => {
    const user = userEvent.setup();
    signedIn();
    render(<AppHeader />);
    await user.click(await screen.findByRole("button", { name: /theme:/i }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Dark" }));
    expect(mockSetMode).toHaveBeenCalledWith("dark");

    await user.click(screen.getByRole("button", { name: /theme:/i }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Auto" }));
    expect(mockSetMode).toHaveBeenCalledWith("system");
  });

  it("gives the account button an accessible name with the email, with compact-collapse classes on the text", () => {
    signedIn();
    const { container } = render(<AppHeader />);
    const btn = screen.getByRole("button", { name: /account menu/i });
    expect(btn).toHaveAccessibleName(/test\.user@example\.com/);
    expect(container.querySelector('[class*="greeting"]')).not.toBeNull();
    expect(container.querySelector('[class*="brandName"]')).not.toBeNull();
    expect(screen.getByText("TU")).toBeInTheDocument();
    expect(screen.getByText("Test User")).toBeInTheDocument();
  });

  it("uses the sign-ink fill with sign-coloured initials on the avatar", () => {
    signedIn();
    const { container } = render(<AppHeader />);
    const avatar = container.querySelector('[class*="avatar"]');
    expect(avatar).toHaveTextContent("TU");
    // The pairing itself lives in app-header.module.css (jest does not load CSS);
    // assert the real file so the two vars cannot drift to the same value.
    const css = fs.readFileSync(path.join(__dirname, "../components/shell/app-header.module.css"), "utf8");
    expect(css).toMatch(/\.avatar \{[^}]*background: var\(--wf-sign-ink\);[^}]*color: var\(--wf-sign\);/);
  });

  it("shows the email, Settings and Sign out in the account menu", async () => {
    const user = userEvent.setup();
    signedIn();
    render(<AppHeader />);
    await user.click(screen.getByRole("button", { name: /account menu/i }));
    expect(await screen.findByText("test.user@example.com", { selector: '[role="menu"] *' })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /settings/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /sign out/i })).toBeInTheDocument();
  });

  it("navigates to settings", async () => {
    const user = userEvent.setup();
    signedIn();
    render(<AppHeader />);
    await user.click(screen.getByRole("button", { name: /account menu/i }));
    await user.click(await screen.findByRole("menuitem", { name: /settings/i }));
    expect(mockPush).toHaveBeenCalledWith("/trips/settings");
  });

  it.each([false, true])("signs out, and says so when it failed: %s", async (failed) => {
    if (failed) mockLogout.mockRejectedValue(new Error("offline"));
    const error = jest.spyOn(toast, "error").mockReturnValue("");
    const user = userEvent.setup();
    signedIn();
    render(<AppHeader />);
    await user.click(screen.getByRole("button", { name: /account menu/i }));
    await user.click(await screen.findByRole("menuitem", { name: /sign out/i }));
    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
    });
    expect(error.mock.calls.length).toBe(failed ? 1 : 0);
  });

  it("renders a named placeholder account button while auth loads", () => {
    mockUseAuth.mockReturnValue({ user: null, isLoading: true, logout: mockLogout });
    render(<AppHeader />);
    const btn = screen.getByRole("button", { name: /account menu/i });
    expect(btn).toBeDisabled();
    expect(screen.getByText("--")).toBeInTheDocument();
  });

  it("falls back to a two-letter avatar for single-word emails", () => {
    signedIn("bob@example.com");
    render(<AppHeader />);
    expect(screen.getByText("BO")).toBeInTheDocument();
  });
});
