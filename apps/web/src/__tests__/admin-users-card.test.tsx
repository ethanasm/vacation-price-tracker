import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { AdminUsersCard } from "@/components/admin-users-card";

const mockList = jest.fn();
const mockSetApproved = jest.fn();
jest.mock("@/lib/api", () => ({
  api: {
    userAccess: {
      list: (...args: unknown[]) => mockList(...args),
      setApproved: (...args: unknown[]) => mockSetApproved(...args),
    },
  },
}));

jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const user = (overrides: Record<string, unknown>) => ({
  id: "u1",
  email: "owner@example.com",
  approved: true,
  admitted: true,
  exempt: false,
  is_admin: false,
  created_at: "2026-12-01T00:00:00Z",
  spent_today_usd: 0.12,
  hit_cap_today: false,
  ...overrides,
});

const OWNER = user({ id: "u1", email: "owner@example.com", is_admin: true, exempt: true, spent_today_usd: 1.25 });
const CAPPED = user({ id: "u2", email: "capped@example.com", spent_today_usd: 0.5, hit_cap_today: true });
const WAITING = user({ id: "u3", email: "new@example.com", approved: false, spent_today_usd: null });
const BLOCKED = user({ id: "u4", email: "blocked@example.com", admitted: false, spent_today_usd: 0 });

const ACCESS = {
  users: [OWNER, CAPPED, WAITING, BLOCKED],
  cap_usd: 0.5,
  max_users: 10,
  seats_used: 3,
  signup_requires_approval: true,
  spent_today_usd: 1.87,
};

const row = (email: string) => screen.getByText(email).closest("li") as HTMLElement;
const approvedSwitch = (email: string) => screen.getByRole("switch", { name: `Approved: ${email}` });

describe("AdminUsersCard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockList.mockResolvedValue(ACCESS);
  });

  it("shows a loading line, then the summary and one row per user", async () => {
    render(<AdminUsersCard currentUserId="u1" />);

    expect(screen.getByRole("heading", { name: "Users" })).toBeInTheDocument();
    expect(screen.getByText("Loading users…")).toBeInTheDocument();

    expect(
      await screen.findByText("3 of 10 seats used. Cap $0.50 per user per day. Spent today: $1.87.")
    ).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);

    // Spend against the cap, per user.
    expect(within(row("owner@example.com")).getByText("$1.25, no cap")).toBeInTheDocument();
    expect(within(row("capped@example.com")).getByText("$0.50 of $0.50")).toBeInTheDocument();
    expect(within(row("new@example.com")).getByText("Spend unavailable")).toBeInTheDocument();
    expect(within(row("blocked@example.com")).getByText("$0.00 of $0.50")).toBeInTheDocument();

    // Badges where they apply.
    expect(within(row("owner@example.com")).getByText("Admin")).toBeInTheDocument();
    expect(within(row("owner@example.com")).getByText("No cap")).toBeInTheDocument();
    expect(within(row("capped@example.com")).getByText("Hit cap today")).toBeInTheDocument();
    expect(within(row("new@example.com")).getByText("Waiting")).toBeInTheDocument();
    expect(within(row("blocked@example.com")).getByText("Not on allowlist")).toBeInTheDocument();
    expect(within(row("capped@example.com")).queryByText("Admin")).not.toBeInTheDocument();

    // The switches reflect approval; the signed-in admin's own switch is off limits.
    expect(approvedSwitch("capped@example.com")).toBeChecked();
    expect(approvedSwitch("new@example.com")).not.toBeChecked();
    expect(approvedSwitch("owner@example.com")).toBeDisabled();
    expect(approvedSwitch("capped@example.com")).toBeEnabled();
  });

  it("leaves the spend sentence out of the summary when spend cannot be read", async () => {
    mockList.mockResolvedValue({ ...ACCESS, spent_today_usd: null });
    render(<AdminUsersCard />);

    expect(await screen.findByText("3 of 10 seats used. Cap $0.50 per user per day.")).toBeInTheDocument();
  });

  it("says so when the list cannot be loaded", async () => {
    mockList.mockRejectedValue(new Error("forbidden"));
    render(<AdminUsersCard />);

    expect(await screen.findByText("Failed to load users.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("approving a user calls the API, keeps the switch on and rereads the summary", async () => {
    const actor = userEvent.setup();
    mockSetApproved.mockResolvedValue({ ...WAITING, approved: true });
    render(<AdminUsersCard currentUserId="u1" />);
    await screen.findByText("new@example.com");
    mockList.mockResolvedValue({
      ...ACCESS,
      seats_used: 4,
      users: [OWNER, CAPPED, { ...WAITING, approved: true }, BLOCKED],
    });

    await actor.click(approvedSwitch("new@example.com"));

    expect(mockSetApproved).toHaveBeenCalledWith("u3", true);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("new@example.com approved"));
    expect(approvedSwitch("new@example.com")).toBeChecked();
    // No longer waiting, and the seat count follows the reread.
    expect(within(row("new@example.com")).queryByText("Waiting")).not.toBeInTheDocument();
    expect(
      await screen.findByText("4 of 10 seats used. Cap $0.50 per user per day. Spent today: $1.87.")
    ).toBeInTheDocument();
    expect(mockList).toHaveBeenCalledTimes(2);
  });

  it("turning a user off calls the API with approved false", async () => {
    const actor = userEvent.setup();
    mockSetApproved.mockResolvedValue({ ...CAPPED, approved: false });
    render(<AdminUsersCard currentUserId="u1" />);
    await screen.findByText("capped@example.com");
    mockList.mockResolvedValue({
      ...ACCESS,
      seats_used: 2,
      users: [OWNER, { ...CAPPED, approved: false }, WAITING, BLOCKED],
    });

    await actor.click(approvedSwitch("capped@example.com"));

    expect(mockSetApproved).toHaveBeenCalledWith("u2", false);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("capped@example.com turned off"));
    expect(approvedSwitch("capped@example.com")).not.toBeChecked();
  });

  it("flips the switch at once and puts it back with the server's detail when the API refuses", async () => {
    const actor = userEvent.setup();
    let refuse: (err: Error) => void = () => {};
    mockSetApproved.mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      })
    );
    render(<AdminUsersCard currentUserId="u1" />);
    await screen.findByText("new@example.com");

    await actor.click(approvedSwitch("new@example.com"));

    // Optimistic: on before the server answers, and every switch waits.
    expect(approvedSwitch("new@example.com")).toBeChecked();
    expect(approvedSwitch("capped@example.com")).toBeDisabled();

    refuse(
      Object.assign(new Error("Conflict"), {
        status: 409,
        detail: "All seats are taken. Raise MAX_USERS or turn off another account first.",
      })
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Failed to update user", {
        description: "All seats are taken. Raise MAX_USERS or turn off another account first.",
      })
    );
    expect(approvedSwitch("new@example.com")).not.toBeChecked();
    expect(approvedSwitch("capped@example.com")).toBeEnabled();
    expect(toast.success).not.toHaveBeenCalled();
    // A refusal does not reread the list.
    expect(mockList).toHaveBeenCalledTimes(1);
  });

  it("falls back to a plain message when the failure has no detail", async () => {
    const actor = userEvent.setup();
    mockSetApproved.mockRejectedValue(new Error("Network error"));
    render(<AdminUsersCard />);
    await screen.findByText("capped@example.com");

    await actor.click(approvedSwitch("capped@example.com"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Failed to update user", { description: "Please try again." })
    );
    expect(approvedSwitch("capped@example.com")).toBeChecked();
  });

  it("keeps the updated row when the background reread fails", async () => {
    const actor = userEvent.setup();
    mockSetApproved.mockResolvedValue({ ...WAITING, approved: true });
    render(<AdminUsersCard />);
    await screen.findByText("new@example.com");
    mockList.mockRejectedValue(new Error("offline"));

    await actor.click(approvedSwitch("new@example.com"));

    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    expect(approvedSwitch("new@example.com")).toBeChecked();
    expect(screen.queryByText("Failed to load users.")).not.toBeInTheDocument();
  });
});
