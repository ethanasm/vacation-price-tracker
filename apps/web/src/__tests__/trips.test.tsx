import { render, screen, waitFor } from "@testing-library/react";
import DashboardLayout from "../app/trips/layout";
import { leaveApp } from "../lib/navigation";

// Mock next/navigation
const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  usePathname: () => "/trips",
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

// Mock useAuth hook
jest.mock("../lib/navigation", () => ({ leaveApp: jest.fn() }));

const mockLogout = jest.fn();
const mockUseAuth = jest.fn();

jest.mock("../context/AuthContext", () => ({
  useAuth: () => mockUseAuth(),
}));

// Mock PlaneLoader component
jest.mock("../components/ui/plane-loader", () => ({
  PlaneLoader: ({ message }: { message?: string }) => (
    <div data-testid="plane-loader">{message || "Loading..."}</div>
  ),
}));

describe("DashboardLayout", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLogout.mockResolvedValue(undefined);
  });

  it("renders its children without drawing a header (pages render their own SignBand)", () => {
    mockUseAuth.mockReturnValue({
      user: { id: "123", email: "test@example.com" },
      isLoading: false,
      logout: mockLogout,
    });

    render(
      <DashboardLayout>
        <div>Child content</div>
      </DashboardLayout>,
    );

    expect(screen.getByText("Child content")).toBeInTheDocument();
    expect(screen.queryByRole("banner")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(mockLogout).not.toHaveBeenCalled();
  });

  it("clears the dead session and returns to landing when auth resolves signed-out", async () => {
    mockUseAuth.mockReturnValue({
      user: null,
      isLoading: false,
      signedOut: "refused",
      logout: mockLogout,
    });

    render(
      <DashboardLayout>
        <div>Child content</div>
      </DashboardLayout>,
    );

    // The middleware let the request through on a cookie the server had
    // revoked; the layout clears it and sends the visitor back to landing.
    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledWith("/?signedout=1");
    });
  });

  it("returns to landing even when the logout call fails", async () => {
    mockLogout.mockRejectedValue(new Error("network down"));
    mockUseAuth.mockReturnValue({
      user: null,
      isLoading: false,
      signedOut: "refused",
      logout: mockLogout,
    });

    render(
      <DashboardLayout>
        <div>Child content</div>
      </DashboardLayout>,
    );

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith("/?signedout=1");
    });
  });

  it.each(["here", "elsewhere"])("clears the page and leaves after a sign-out %s, and again when Back restores it", (signedOut) => {
    mockUseAuth.mockReturnValue({ user: null, isLoading: false, signedOut, logout: mockLogout });
    render(<DashboardLayout>Munich, $3,670</DashboardLayout>);
    expect(screen.queryByText("Munich, $3,670")).not.toBeInTheDocument();
    expect(leaveApp).toHaveBeenCalledTimes(1);
    globalThis.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(leaveApp).toHaveBeenCalledTimes(2);
    // Someone else may have signed in since.
    expect(mockLogout).not.toHaveBeenCalled();
  });

  it("keeps the page when nobody could say who is signed in", () => {
    mockUseAuth.mockReturnValue({ user: null, isLoading: false, signedOut: null, logout: mockLogout });
    render(<DashboardLayout>Munich, $3,670</DashboardLayout>);
    expect(screen.getByText("Munich, $3,670")).toBeInTheDocument();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(leaveApp).not.toHaveBeenCalled();
  });

  it("does not self-heal while auth is still loading", () => {
    mockUseAuth.mockReturnValue({
      user: null,
      isLoading: true,
      logout: mockLogout,
    });

    render(
      <DashboardLayout>
        <div>Child content</div>
      </DashboardLayout>,
    );

    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("renders children when authenticated", () => {
    mockUseAuth.mockReturnValue({
      user: { id: "123", email: "test@example.com" },
      isLoading: false,
      logout: mockLogout,
    });

    render(
      <DashboardLayout>
        <div>Child content</div>
      </DashboardLayout>,
    );

    expect(screen.getByText("Child content")).toBeInTheDocument();
  });
});
