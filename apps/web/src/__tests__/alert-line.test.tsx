import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { AlertLine } from "@/components/trip/alert-line";
import { TripRow, type TripSummary } from "@/components/trips/trip-row";

type Trip = ComponentProps<typeof AlertLine>["trip"];

const PRICES = { total: 14_758, flight: 12_000, hotel: 2_758 };
const BELOW_15K: Trip = {
  alert: { threshold_type: "trip_total", threshold_value: "15000.00" },
  notification_prefs: {
    threshold_type: "trip_total",
    threshold_value: "15000.00",
    notify_without_threshold: false,
    email_enabled: true,
  },
};

function setup(trip: Trip, saved = true) {
  const onSave = jest.fn(async () => saved);
  render(<AlertLine trip={trip} prices={PRICES} onSave={onSave} />);
  return { onSave, user: userEvent.setup() };
}

describe("AlertLine", () => {
  it("says what the alert waits for and how far the price is", () => {
    setup(BELOW_15K);
    expect(screen.getByText("Alert me below $15,000")).toBeInTheDocument();
    expect(screen.getByTestId("alert-gap")).toHaveTextContent("$242 below your alert");
  });

  it("saves a new price and closes", async () => {
    const { onSave, user } = setup(BELOW_15K);
    await user.click(screen.getByRole("button", { name: /Change/ }));
    const field = screen.getByLabelText("Alert me when the total is below");
    expect(field).toHaveValue("15000");
    await user.clear(field);
    await user.type(field, "14,500{Enter}");
    expect(onSave).toHaveBeenCalledWith({
      threshold_type: "trip_total",
      threshold_value: 14_500,
      notify_without_threshold: false,
      email_enabled: true,
    });
    await waitFor(() => expect(screen.queryByTestId("alert-editor")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /Change/ })).toHaveFocus();
  });

  it("refuses a price that isn't one", async () => {
    const { onSave, user } = setup(BELOW_15K);
    await user.click(screen.getByRole("button", { name: /Change/ }));
    await user.clear(screen.getByRole("textbox"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a price above $0");
    expect(screen.getByRole("textbox")).toHaveAttribute("aria-invalid", "true");
    await user.type(screen.getByRole("textbox"), "100000000{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a price up to $99,999,999");
    await user.clear(screen.getByRole("textbox"));
    await user.type(screen.getByRole("textbox"), "1,850,25{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a price like 185.25 or 185,25");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("stays open when the save fails, and Escape closes it", async () => {
    const { user } = setup(BELOW_15K, false);
    await user.click(screen.getByRole("button", { name: /Change/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByTestId("alert-editor")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox"), "{Escape}");
    expect(screen.queryByTestId("alert-editor")).not.toBeInTheDocument();
  });

  it("turns off, keeping the price, or alerts on any drop", async () => {
    const { onSave, user } = setup(BELOW_15K);
    await user.click(screen.getByRole("button", { name: /Change/ }));
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ threshold_value: 15_000, email_enabled: false }));
    await user.click(screen.getByRole("button", { name: /Change/ }));
    await user.click(screen.getByRole("button", { name: "Alert on any drop" }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ threshold_value: 0, notify_without_threshold: true, email_enabled: true }),
    );
  });

  it("offers to set one when there is none, with no Turn off", async () => {
    const { user } = setup({ ...BELOW_15K, alert: null });
    expect(screen.getByText("No price alert")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Set an alert" }));
    expect(screen.getByRole("textbox")).toHaveValue("15000");
    expect(screen.queryByRole("button", { name: "Turn off" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("No price alert")).toBeInTheDocument();
  });

  it("keeps the trip's budget when a side is bought", async () => {
    const { onSave, user } = setup({
      ...BELOW_15K,
      alert: { threshold_type: "hotel_total", threshold_value: "3000" },
      purchases: [{ kind: "flight", price: "12000" }] as Trip["purchases"],
    });
    await user.click(screen.getByRole("button", { name: /Change/ }));
    const field = screen.getByLabelText("Alert me when the hotel is below");
    await user.clear(field);
    await user.type(field, "2500{Enter}");
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ threshold_type: "trip_total", threshold_value: 14_500 }),
    );
  });

  it("warns when the alert can't reach the user", () => {
    setup({ ...BELOW_15K, alert_blocked: "Turn on notifications in Settings to get this alert." });
    expect(screen.getByTestId("alert-blocked")).toHaveTextContent("Turn on notifications in Settings");
  });

  it("says why the alert changed once a side is bought", () => {
    const reason = "Watching hotels under $3,000: $15,000 less the $12,000 paid for flights.";
    setup({
      ...BELOW_15K,
      alert: { threshold_type: "hotel_total", threshold_value: "3000" },
      alert_adjustment: {
        threshold_type: "hotel_total",
        threshold_value: "3000",
        notify_without_threshold: false,
        reason,
      },
    });
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.getByTestId("alert-gap")).toHaveTextContent("Hotel $242 below your alert");
  });
});

describe("the trips list", () => {
  const row: TripSummary = {
    id: "t1",
    name: "Europe",
    origin_airport: "SFO",
    destination_code: "MUC",
    depart_date: "2027-08-25",
    return_date: "2027-09-09",
    is_round_trip: true,
    status: "ACTIVE",
    total_price: 14_758,
    flight_price: 12_000,
    hotel_price: 2_758,
    alert: BELOW_15K.alert,
    updated_at: null,
    purchases: [],
    all_booked: false,
  };

  it("says how far the total is from the alert", () => {
    render(<TripRow trip={row} actions={null} />);
    expect(screen.getByTestId("trip-row-alert")).toHaveTextContent("$242 below your $15,000 alert");
  });

  it("gives no gap to a total that is missing a side", () => {
    const partial = { ...row, total_price: 900, flight_price: 900, hotel_price: null };
    const { rerender } = render(<TripRow trip={partial} actions={null} />);
    expect(screen.getByTestId("trip-row-alert")).toHaveTextContent("Alert below $15,000");
    rerender(<TripRow trip={{ ...partial, track_hotels: false }} actions={null} />);
    expect(screen.getByTestId("trip-row-alert")).toHaveTextContent("$14,100 below your $15,000 alert");
  });

  it.each([
    ["everything is booked", { all_booked: true }],
    ["the trip is over", { status: "EXPIRED" as const }],
    ["the alert is off", { alert: null }],
  ])("says nothing when %s", (_name, change) => {
    render(<TripRow trip={{ ...row, ...change }} actions={null} />);
    expect(screen.queryByTestId("trip-row-alert")).not.toBeInTheDocument();
  });
});
