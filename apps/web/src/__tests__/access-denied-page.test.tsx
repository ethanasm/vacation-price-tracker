import { render, screen } from "@testing-library/react";
import AccessDeniedPage from "../app/access-denied/page";

describe("AccessDeniedPage", () => {
  it("shows the allowlist denial message and a link home", async () => {
    render(await AccessDeniedPage({}));

    expect(
      screen.getByRole("heading", { name: /access denied/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/isn't on the allowlist/i),
    ).toBeInTheDocument();

    const back = screen.getByRole("link", { name: /back to sign in/i });
    expect(back).toHaveAttribute("href", "/");
  });

  it("says sign-ups are full when the api redirects with reason=full", async () => {
    render(await AccessDeniedPage({ searchParams: Promise.resolve({ reason: "full" }) }));

    expect(
      screen.getByRole("heading", { name: /sign-ups are full/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/sign-ups are full right now/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/isn't on the allowlist/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to sign in/i })).toHaveAttribute("href", "/");
  });

  it("says the account is not approved when the api redirects with reason=approval", async () => {
    render(await AccessDeniedPage({ searchParams: Promise.resolve({ reason: "approval" }) }));

    expect(
      screen.getByRole("heading", { name: "Account not approved" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("This account is waiting for approval or has been turned off. Reach out to the owner."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/isn't on the allowlist/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to sign in/i })).toHaveAttribute("href", "/");
  });

  it("points to the other sign-in when the email belongs to an account", async () => {
    render(await AccessDeniedPage({ searchParams: Promise.resolve({ reason: "in-use" }) }));

    expect(screen.getByRole("heading", { name: "That account uses another sign-in" })).toBeInTheDocument();
  });

  it("keeps the allowlist message for any other reason", async () => {
    render(await AccessDeniedPage({ searchParams: Promise.resolve({ reason: "other" }) }));

    expect(screen.getByText(/isn't on the allowlist/i)).toBeInTheDocument();
  });
});
