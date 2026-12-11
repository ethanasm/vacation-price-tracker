import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RemovedOffersSection } from "../components/trip-form/removed-offers-section";
import type { ExcludedOffer } from "../lib/api";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

jest.mock("../lib/api", () => {
  class ApiError extends Error {
    status: number;
    detail: string;
    constructor(status: number, message: string, detail?: string) {
      super(message);
      this.status = status;
      this.detail = detail ?? message;
    }
  }
  return { ApiError, api: { trips: { restoreOffer: jest.fn() } } };
});

import { ApiError, api } from "../lib/api";
import { toast } from "sonner";

const restoreOffer = api.trips.restoreOffer as jest.Mock;

const united: ExcludedOffer = {
  id: "ex-ua",
  kind: "flight",
  offer_key: "f1:2026-08-22:UA508",
  label: "United UA508",
  created_at: "2026-08-02T00:00:00Z",
};
const alaska: ExcludedOffer = {
  id: "ex-as",
  kind: "flight",
  offer_key: "f1:2026-08-22:AS1",
  label: "Alaska AS1",
  created_at: "2026-08-01T00:00:00Z",
};
const riverhouse: ExcludedOffer = {
  id: "ex-river",
  kind: "hotel",
  offer_key: "h1:riverhouse",
  label: "Riverhouse",
  created_at: "2026-08-01T12:00:00Z",
};

function renderSection(offers: ExcludedOffer[], onRestored = jest.fn()) {
  render(<RemovedOffersSection tripId="t1" offers={offers} onRestored={onRestored} />);
  return { onRestored };
}

beforeEach(() => {
  jest.clearAllMocks();
  restoreOffer.mockResolvedValue(undefined);
});

describe("RemovedOffersSection", () => {
  it("titles the section", () => {
    renderSection([]);
    expect(screen.getByText("Removed from tracking")).toBeInTheDocument();
  });

  it("shows the empty state when nothing is removed", () => {
    renderSection([]);
    expect(
      screen.getByText("Nothing removed. Remove a flight or hotel from its row on the trip page."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Restore\b/ })).not.toBeInTheDocument();
  });

  it("lists flights and hotels under their own subheads, in the order given", () => {
    renderSection([united, riverhouse, alaska]);
    const flights = screen.getByRole("list", { name: "Flights" });
    const hotels = screen.getByRole("list", { name: "Hotels" });
    expect(within(flights).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("United UA508"),
      expect.stringContaining("Alaska AS1"),
    ]);
    expect(within(hotels).getByText("Riverhouse")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing removed/)).not.toBeInTheDocument();
  });

  it("omits the heading of an empty group", () => {
    renderSection([riverhouse]);
    expect(screen.queryByRole("heading", { name: "Flights" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Hotels" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Flights" })).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Hotels" })).toBeInTheDocument();
  });

  it("restores an offer, drops its row and tells the page", async () => {
    const { onRestored } = renderSection([united, riverhouse]);
    const row = screen.getByText("United UA508").closest("li") as HTMLElement;
    await userEvent.click(within(row).getByRole("button", { name: /^Restore\b/ }));
    expect(restoreOffer).toHaveBeenCalledWith("t1", "ex-ua");
    await waitFor(() => expect(screen.queryByText("United UA508")).not.toBeInTheDocument());
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Riverhouse")).toBeInTheDocument();
  });

  it("is a plain button, not a form submit", () => {
    renderSection([united]);
    expect(screen.getByRole("button", { name: /^Restore\b/ })).toHaveAttribute("type", "button");
  });

  it("disables the button while restoring", async () => {
    let resolve: () => void = () => {};
    restoreOffer.mockReturnValue(new Promise<void>((r) => (resolve = r)));
    renderSection([united]);
    const button = screen.getByRole("button", { name: /^Restore\b/ });
    await userEvent.click(button);
    expect(button).toBeDisabled();
    resolve();
    await waitFor(() => expect(screen.queryByText("United UA508")).not.toBeInTheDocument());
  });

  it("keeps the row and shows the error when restoring fails", async () => {
    restoreOffer.mockRejectedValue(new ApiError(500, "Failed to restore", "Database error"));
    const { onRestored } = renderSection([united]);
    await userEvent.click(screen.getByRole("button", { name: /^Restore\b/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Database error"));
    expect(screen.getByText("United UA508")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Restore\b/ })).toBeEnabled();
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("names each Restore button after its offer", () => {
    renderSection([united, riverhouse]);
    expect(screen.getByRole("button", { name: "Restore United UA508" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore Riverhouse" })).toBeInTheDocument();
  });

  it("treats a 404 as already restored: drops the row and tells the page", async () => {
    restoreOffer.mockRejectedValue(new ApiError(404, "Not Found", "Removed offer not found"));
    const { onRestored } = renderSection([united, riverhouse]);
    await userEvent.click(screen.getByRole("button", { name: "Restore United UA508" }));
    await waitFor(() => expect(screen.queryByText("United UA508")).not.toBeInTheDocument());
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByText("Riverhouse")).toBeInTheDocument();
  });

  it("shows a generic error for a non-API failure", async () => {
    restoreOffer.mockRejectedValue(new Error("network"));
    renderSection([united]);
    await userEvent.click(screen.getByRole("button", { name: /^Restore\b/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to restore"));
  });

  it("shows the empty state once the last offer is restored", async () => {
    renderSection([riverhouse]);
    await userEvent.click(screen.getByRole("button", { name: /^Restore\b/ }));
    await waitFor(() => expect(screen.getByText(/Nothing removed/)).toBeInTheDocument());
  });
});
