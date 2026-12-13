import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import HomePage from "./page";

const mockRedirectTo = jest.fn();

jest.mock("./page.module.css", () => ({}));
jest.mock("../lib/navigation", () => ({
  redirectTo: (url: string) => mockRedirectTo(url),
}));

describe("HomePage (sign-in)", () => {
  beforeEach(() => {
    mockRedirectTo.mockClear();
  });

  it("renders the decided headline and body", () => {
    render(<HomePage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Know when your trip gets cheaper." }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Track the flights and hotel for a trip together, see how today's price compares with its own history, and get an email when it drops.",
      ),
    ).toBeInTheDocument();
  });

  it("renders the feature items", () => {
    render(<HomePage />);

    expect(screen.getByText("Flights")).toBeInTheDocument();
    expect(screen.getByText("Hotels")).toBeInTheDocument();
    expect(screen.getByText("Price alerts")).toBeInTheDocument();
  });

  it("drops the optimizer headline and the invented stats", () => {
    const { container } = render(<HomePage />);

    expect(container.textContent).not.toMatch(/avg\. savings|date combinations/);
    expect(container.textContent).not.toMatch(/Date-Range Optimizer|vacation window/);
  });

  it("renders the sign-in card with the decided copy", () => {
    render(<HomePage />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Ready to get started?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Sign in to create your first trip and start tracking prices."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Google sign-in only. We never store passwords."),
    ).toBeInTheDocument();
  });

  it("links the legal pages from the footer, signed out", () => {
    render(<HomePage />);

    const legal = within(screen.getByRole("navigation", { name: "Legal" }));
    expect(legal.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
    expect(legal.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    expect(legal.getByRole("link", { name: "Delete account" })).toHaveAttribute(
      "href",
      "/account-deletion",
    );
  });

  it("shows Google's mark on a labelled sign-in button", () => {
    render(<HomePage />);

    const button = screen.getByRole("button", { name: "Sign in with Google" });
    expect(button.querySelector('img[src="/google-g.svg"]')).not.toBeNull();
  });

  it("calls redirectTo when the Google button is clicked", async () => {
    const user = userEvent.setup();

    render(<HomePage />);
    await user.click(screen.getByRole("button", { name: "Sign in with Google" }));

    expect(mockRedirectTo).toHaveBeenCalledWith(
      "https://localhost:8000/v1/auth/google/start",
    );
  });
});
