import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import HomePage from "./page";
import { cameFromIphone } from "../lib/arrival";

const mockRedirectTo = jest.fn();

const mockOptions = jest.fn();
jest.mock("../lib/api", () => ({ api: { auth: { options: () => mockOptions() } } }));

jest.mock("./page.module.css", () => ({}));
jest.mock("../lib/navigation", () => ({
  redirectTo: (url: string) => mockRedirectTo(url),
}));

describe("HomePage (sign-in)", () => {
  beforeEach(() => {
    mockRedirectTo.mockClear();
    mockOptions.mockReset().mockRejectedValue(new Error("offline"));
    globalThis.history.replaceState(null, "", "/");
  });

  it("renders the decided headline and body", () => {
    render(<HomePage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Know when your trip gets cheaper." }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Track the flights and hotel for a trip together. Every morning the price is checked, and you hear when it drops.",
      ),
    ).toBeInTheDocument();
  });

  it("notes that a Pinpoints link from the iPhone app led here", () => {
    globalThis.history.replaceState(null, "", "/?from=pinpoints_ios");
    render(<HomePage />);
    expect(cameFromIphone()).toBe(true);
  });

  it("shows the example trip and says that it is one", () => {
    render(<HomePage />);

    expect(screen.getByRole("img", { name: /^Example trip on a departures board/ })).toBeInTheDocument();
  });

  it("says what the app does and that it doesn't book", () => {
    render(<HomePage />);

    for (const name of ["Add the trip", "It checks every morning", "You hear when it drops"]) {
      expect(screen.getByRole("heading", { level: 3, name })).toBeInTheDocument();
    }
    expect(screen.getByText(/We don't take bookings or payments/)).toBeInTheDocument();
  });

  it("drops the optimizer headline and the invented stats", () => {
    const { container } = render(<HomePage />);

    expect(container.textContent).not.toMatch(/avg\. savings|date combinations/);
    expect(container.textContent).not.toMatch(/Date-Range Optimizer|vacation window/);
  });

  it("renders the closing sign-in with the decided copy", () => {
    render(<HomePage />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Put your next trip on watch." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "#signin");
    expect(
      screen.getByText("Google sign-in only. We never store passwords."),
    ).toBeInTheDocument();
  });

  it("gives Google's app check the name, the reason and the privacy policy without scripts", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(<HomePage />);

    // getByText throws when it finds nothing; the page isn't attached to the document.
    expect(within(page).getByText("Vacation Price Tracker")).toBeTruthy();
    expect(
      within(page).getByText(
        "Vacation Price Tracker uses Google sign-in to create your account and recognize you when you come back. It stores your email address, which price alerts go to, and Google's ID for you, but not your name or picture.",
      ),
    ).toBeTruthy();
    // Both sets of sign-in buttons have the terms beside them.
    const policies = within(page).getAllByRole("link", { name: "privacy policy" });
    expect(policies.map((link) => link.getAttribute("href"))).toEqual(["/privacy", "/privacy"]);
  });

  it("links the support and legal pages from the footer, signed out", () => {
    render(<HomePage />);

    const legal = within(screen.getByRole("navigation", { name: "Help and legal" }));
    expect(legal.getByRole("link", { name: "Support" })).toHaveAttribute("href", "/support");
    expect(legal.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
    expect(legal.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    expect(legal.getByRole("link", { name: "Delete account" })).toHaveAttribute(
      "href",
      "/account-deletion",
    );
  });

  it("shows Google's mark on a labelled sign-in button", () => {
    render(<HomePage />);

    const buttons = screen.getAllByRole("button", { name: "Sign in with Google" });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.querySelector('img[src="/google-g.svg"]')).not.toBeNull();
    }
  });

  it("offers Apple only where the server has it", async () => {
    mockOptions.mockResolvedValue({ apple: true });
    const user = userEvent.setup();
    render(<HomePage />);

    const buttons = await screen.findAllByRole("button", { name: "Sign in with Apple" });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]);
    expect(mockRedirectTo).toHaveBeenCalledWith("https://localhost:8000/v1/auth/apple/start");
    expect(
      screen.getByText("Google or Apple sign-in only. We never store passwords."),
    ).toBeInTheDocument();
  });

  it("says so when a sign-in failed", () => {
    globalThis.history.replaceState(null, "", "/?error=apple");
    render(<HomePage />);
    expect(screen.getByRole("alert")).toHaveTextContent("The sign-in didn't work. Please try again.");
  });

  it("calls redirectTo when the Google button is clicked", async () => {
    const user = userEvent.setup();

    render(<HomePage />);
    await user.click(screen.getAllByRole("button", { name: "Sign in with Google" })[0]);

    expect(mockRedirectTo).toHaveBeenCalledWith(
      "https://localhost:8000/v1/auth/google/start",
    );
  });
});
