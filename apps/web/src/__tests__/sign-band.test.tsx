import { render, screen } from "@testing-library/react";
import { SignBand } from "../components/shell/sign-band";

jest.mock("../components/shell/app-header", () => ({
  AppHeader: () => <div data-testid="app-header" />,
}));

describe("SignBand", () => {
  it("renders the app header and the page title", () => {
    render(<SignBand title="Your trips" />);
    expect(screen.getByTestId("app-header")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Your trips" })).toBeInTheDocument();
  });

  it("renders kicker and subtitle when given", () => {
    render(<SignBand title="Edit trip" kicker="Hawaii" subtitle="Update settings" />);
    expect(screen.getByText("Hawaii")).toBeInTheDocument();
    expect(screen.getByText("Update settings")).toBeInTheDocument();
  });

  it("renders a back link", () => {
    render(<SignBand title="Settings" back={{ href: "/trips", label: "Trips" }} />);
    const link = screen.getByRole("link", { name: /trips/i });
    expect(link).toHaveAttribute("href", "/trips");
  });

  it("renders actions", () => {
    render(<SignBand title="Trips" actions={<button type="button">Refresh</button>} />);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
  });

  it("omits back link and actions when not given", () => {
    render(<SignBand title="Trips" />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
