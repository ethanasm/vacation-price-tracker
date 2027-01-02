import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    constructor(readonly status: number, message: string, readonly detail?: string) {
      super(message);
    }
  }
  return {
    ApiError,
    api: { trips: { bookingOptions: jest.fn() } },
    sellerUrl: (path: string) => `https://api.test${path}`,
  };
});

import { BookDialog } from "@/components/trip/book-dialog";
import { api, ApiError } from "@/lib/api";

const ask = api.trips.bookingOptions as jest.Mock;
const option = (seller: string, price: string, over = {}) => ({
  seller,
  price,
  name: null,
  includes: [],
  tracked: false,
  fits: true,
  link: `/v1/book/${seller}`,
  ...over,
});
const ticket = (title: string, options: unknown[], over = {}) => ({
  ticket_id: title,
  title,
  detail: "UA1",
  last_price: null,
  problem: null,
  options,
  ...over,
});
const found = (...tickets: unknown[]) => ({ kind: "flight", checked_at: "", travelers: 2, tickets });

function open() {
  const onClose = jest.fn();
  const onBooked = jest.fn();
  render(<BookDialog tripId="t1" kind="flight" onClose={onClose} onBooked={onBooked} />);
  return { onClose, onBooked };
}

beforeEach(() => ask.mockReset());

it("lists each fare with what it includes and a link that opens in a new tab", async () => {
  ask.mockResolvedValue(
    found(
      ticket("SFO → LIS", [
        option("TAP", "1324", { name: "Economy", includes: ["Free seat selection"], tracked: true }),
        option("Basic Air", "1200", { fits: false, link: null }),
      ]),
    ),
  );
  open();
  expect(screen.getByRole("status")).toHaveTextContent("Asking who sells these flights");
  const link = await screen.findByRole("link", { name: /Book at TAP/ });
  expect(link).toHaveAttribute("href", "https://api.test/v1/book/TAP");
  expect(link).toHaveAttribute("target", "_blank");
  expect(screen.getByText("Free seat selection")).toBeInTheDocument();
  expect(screen.getByText("The price you track")).toBeInTheDocument();
  expect(screen.queryByText("Basic Air")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show 1 fare your fare settings leave out" }));
  expect(screen.getByText("Basic Air")).toBeInTheDocument();
  expect(screen.getByText(/No link to this seller/)).toBeInTheDocument();
});

it("asks whether it was booked once a seller was opened for every ticket", async () => {
  ask.mockResolvedValue(found(ticket("SFO → LIS", [option("TAP", "700")]), ticket("OPO → SFO", [option("UA", "650.50")])));
  const { onBooked, onClose } = open();
  await userEvent.click(await screen.findByRole("link", { name: /Book at TAP/ }));
  expect(screen.queryByText("Did you book your flights?")).not.toBeInTheDocument();
  await userEvent.click(within(screen.getByRole("region", { name: "OPO → SFO" })).getByRole("link"));
  await userEvent.click(screen.getByRole("button", { name: "Yes, I booked" }));
  expect(onBooked).toHaveBeenCalledWith("flight", 1350.5, null);
  await userEvent.click(screen.getByRole("button", { name: "Not yet" }));
  expect(onClose).toHaveBeenCalled();
});

it("says why there is nothing to book", async () => {
  ask.mockResolvedValue(
    found(
      ticket("SFO → LIS", [], { problem: "These flights aren't listed any more." }),
      ticket("OPO → SFO", [option("Cheapo", "500", { fits: false })]),
    ),
  );
  open();
  expect(await screen.findByText("These flights aren't listed any more.")).toBeInTheDocument();
  expect(screen.getByText("Nothing for sale now fits this trip's settings.")).toBeInTheDocument();
});

it("shows the reason when the sellers can't be asked, and asks again", async () => {
  ask.mockRejectedValueOnce(new ApiError(502, "Bad", "Try again in a few minutes."));
  ask.mockRejectedValueOnce(new Error("network"));
  ask.mockResolvedValueOnce(found(ticket("SFO → LIS", [option("TAP", "700")])));
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("Try again in a few minutes.");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't find out who sells this");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: /Book at TAP/ })).toBeInTheDocument();
});
