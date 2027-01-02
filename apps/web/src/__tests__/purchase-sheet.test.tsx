import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public detail = message,
      public type?: string,
    ) {
      super(message);
    }
  }
  const trips = Object.fromEntries(
    ["markBought", "undoPurchase", "saveCancellation", "removeCancellation"].map((name) => [name, jest.fn()]),
  );
  return { ApiError, api: { trips } };
});

import { BoughtGroup } from "@/components/trip-detail/bought-group";
import { type PurchaseRequest, PurchaseSheet } from "@/components/trip-detail/purchase-sheet";
import { ApiError, api, type Purchase, type TripDetail } from "@/lib/api";
import { toast } from "sonner";

const calls = api.trips as unknown as Record<string, jest.Mock>;
const NOW = new Date("2027-03-01T12:00:00Z");
const hotel = {
  id: "p1",
  kind: "hotel",
  price: "1850",
  purchased_on: "2027-03-01",
  label: "Hotel Bayerischer Hof",
  cancellation_revision: null,
} as unknown as Purchase;
const deadline = {
  purchase_id: "p1",
  date: "2027-09-18",
  time: "18:00:00",
  time_zone: "Europe/Berlin",
  repeated_time: null,
  cutoff_at: "2027-09-18T16:00:00Z",
  remind: true,
  revision: "r1",
  reminders: [
    { hours_before: 72, due_at: "2027-09-15T16:00:00Z", status: "pending" },
    { hours_before: 24, due_at: "2027-09-17T16:00:00Z", status: "pending" },
  ],
};
const trip = (over: Record<string, unknown> = {}) =>
  ({
    id: "t1",
    name: "Munich",
    status: "active",
    depart_date: "2027-09-18",
    return_date: "2027-09-26",
    adults: 2,
    flight_prefs: { cabin: "economy" },
    hotel_prefs: { rooms: 1, check_in: "2027-09-19", check_out: "2027-09-26" },
    purchases: [],
    hotel_cancellation: null,
    reminder_channels: ["email", "push"],
    ...over,
  }) as unknown as TripDetail;
const SALE = {
  flight: { name: "UA194 / UA195", price: 1820, offerKey: "f" },
  hotel: { name: "Hotel Bayerischer Hof", price: 1850, offerKey: "h" },
};
const onClose = jest.fn();
const onReload = jest.fn();

let arrive: (trip: TripDetail) => void;

function open(request: PurchaseRequest, first = trip(), { forSale = SALE as object, deadlines = true } = {}) {
  function Page() {
    const [current, setCurrent] = useState(first);
    arrive = (next) => act(() => setCurrent(next));
    return (
      <PurchaseSheet
        trip={current}
        forSale={forSale}
        deadlines={deadlines}
        request={request}
        onClose={onClose}
        onReload={async () => {
          const fresh = (await onReload()) as TripDetail | null;
          if (fresh) setCurrent(fresh);
          return fresh;
        }}
      />
    );
  }
  return render(<Page />);
}
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const flip = (name: string) => fireEvent.click(screen.getByRole("switch", { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const typeBerlin = (date = "2027-09-18", time = "18:00") => {
  type("Cutoff date", date);
  type("Cutoff time", time);
  type("Property time zone", "Europe/Berlin");
};
const problem = () => screen.getByRole("alert").textContent;

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW, doNotFake: ["setTimeout", "setInterval", "queueMicrotask", "setImmediate", "nextTick"] });
  onReload.mockResolvedValue(trip());
  for (const call of Object.values(calls)) call.mockResolvedValue(undefined);
});
afterEach(() => jest.useRealTimers());

describe("marking as bought", () => {
  it("saves the receipt's price and the deadline in one request", async () => {
    open({ step: "mark", kind: "hotel", paid: 1799.5, listed: "Sep 16" });
    expect(screen.getByLabelText("Total paid · USD")).toHaveValue("1799.50");
    expect(screen.getByRole("dialog")).toHaveTextContent("Sep 19–26 · 7 nights · 1 room");
    expect(screen.getByRole("dialog")).toHaveTextContent("No booking is made. Flights stay tracked.");
    expect(screen.queryByLabelText("Cutoff date")).not.toBeInTheDocument();
    flip("Free cancellation");
    expect(screen.getByRole("dialog")).toHaveTextContent("Listing suggested Sep 16. Use the exact hotel time on your receipt.");
    expect(screen.getByLabelText("Cutoff date")).toHaveValue("");
    expect(screen.getByRole("switch", { name: "Remind me 72h and 24h before" })).toHaveAttribute("aria-checked", "false");
    await press("Mark hotel as bought");
    expect(calls.markBought).not.toHaveBeenCalled();
    expect(problem()).toBe("Enter the cutoff date on your receipt.");
    expect(document.activeElement).toBe(screen.getByLabelText("Cutoff date"));
    typeBerlin();
    flip("Remind me 72h and 24h before");
    const preview = screen.getByTestId("reminder-preview");
    expect(preview).toHaveTextContent("Sep 18, 6:00 PM GMT+2 · Hotel time");
    expect(preview).toHaveTextContent(/72h before.*Sep 15.*24h before.*Sep 17/);
    await press("Mark hotel as bought");
    expect(calls.markBought).toHaveBeenCalledWith("t1", {
      kind: "hotel",
      price: "1799.50",
      purchased_on: "2027-03-01",
      label: "Hotel Bayerischer Hof",
      offer_key: "h",
      cancellation: { date: "2027-09-18", time: "18:00", time_zone: "Europe/Berlin", repeated_time: null, remind: true, revision: null },
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps what was typed on each side, and sends only that side", async () => {
    open({ step: "mark", kind: "flight" });
    type("Total paid · USD", "1820.50");
    await press("Hotel");
    flip("Free cancellation");
    type("Cutoff time", "18:00");
    await press("Flights");
    expect(screen.getByLabelText("Total paid · USD")).toHaveValue("1820.50");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("The hotel stays tracked.");
    await press("Hotel");
    expect(screen.getByLabelText("Cutoff time")).toHaveValue("18:00");
    await press("Flights");
    await press("Mark flights as bought");
    expect(calls.markBought.mock.calls[0][1]).toEqual({ kind: "flight", price: "1820.50", purchased_on: "2027-03-01", label: "UA194 / UA195", offer_key: "f" });
  });

  it("asks for a name when nothing is picked, and hides the choice on a one-sided trip", async () => {
    open({ step: "mark", kind: "hotel" }, trip(), { forSale: { hotel: { name: null, price: null, offerKey: null } }, deadlines: false });
    expect(screen.queryByRole("button", { name: "Flights" })).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("Price checks stop for this trip.");
    await press("Mark hotel as bought");
    expect(document.activeElement).toBe(screen.getByLabelText("Which hotel"));
    type("Which hotel", "Motel One");
    await press("Mark hotel as bought");
    expect(problem()).toBe("Enter what you paid, up to $100,000");
    type("Total paid · USD", "$1,420.10");
    expect(problem()).toBe("");
    await press("Mark hotel as bought");
    expect(calls.markBought.mock.calls[0][1]).toMatchObject({ label: "Motel One", price: "1420.10" });
  });

  it("won't mark a side twice", () => {
    open({ step: "mark", kind: "hotel" }, trip({ purchases: [{ ...hotel, kind: "flight" }] }), { forSale: { hotel: SALE.hotel } });
    expect(screen.getByRole("button", { name: "Flights" })).toBeDisabled();
  });

  it("stays open with what was typed when it can't be saved, and keeps the button in view", async () => {
    const scrolled = jest.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    open({ step: "mark", kind: "hotel" });
    calls.markBought.mockRejectedValue(new Error("offline"));
    screen.getByRole("button", { name: "Mark hotel as bought" }).focus();
    expect(scrolled).not.toHaveBeenCalled();
    await press("Mark hotel as bought");
    expect(problem()).toBe("Failed to mark as bought");
    // The line for the problem was there, empty. Its words are what moves the button.
    expect(scrolled.mock.contexts).toEqual([screen.getByRole("button", { name: "Mark hotel as bought" })]);
    scrolled.mockRestore();
    calls.markBought.mockRejectedValue(new ApiError(409, "Off", "Cancellation reminders are turned off right now.", "x/cancellation-reminders-off"));
    await press("Mark hotel as bought");
    expect(problem()).toBe("Cancellation reminders are turned off right now.");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on the trip as it is when the side was bought elsewhere", async () => {
    open({ step: "mark", kind: "hotel" });
    calls.markBought.mockRejectedValue(new ApiError(409, "Bought", "Already bought.", "x/already-bought"));
    await press("Mark hotel as bought");
    expect(toast.error).toHaveBeenCalledWith("Already bought.");
    expect(onReload).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("the receipt's cutoff", () => {
  it("asks which of two, and refuses a time the clocks skip or one that has passed", async () => {
    open({ step: "deadline" }, trip({ purchases: [hotel] }), { forSale: {} });
    flip("Remind me 72h and 24h before");
    expect(screen.getByTestId("reminder-preview")).toHaveTextContent("Enter all three receipt details to see reminder times.");
    typeBerlin("2027-03-28", "02:30");
    expect(screen.getByTestId("reminder-preview")).toHaveTextContent("The clocks jump past this time.");
    typeBerlin("2027-02-28");
    await press("Save deadline");
    expect(problem()).toBe("That time has already passed where the hotel is.");
    typeBerlin("2027-10-31", "02:30");
    await press("Save deadline");
    expect(document.activeElement).toBe(screen.getByLabelText("This time occurs twice. Which one?"));
    type("This time occurs twice. Which one?", "second");
    expect(screen.getByTestId("reminder-preview")).toHaveTextContent("Oct 31, 2:30 AM GMT+1 · Hotel time");
    await press("Save deadline");
    expect(calls.saveCancellation).toHaveBeenCalledWith("t1", "p1", {
      date: "2027-10-31",
      time: "02:30",
      time_zone: "Europe/Berlin",
      repeated_time: "second",
      remind: true,
      revision: null,
    });
    expect(toast.success).toHaveBeenCalledWith("Deadline saved", { description: undefined });
  });

  it("says when no reminder could arrive", () => {
    open({ step: "deadline" }, trip({ purchases: [hotel], reminder_channels: [] }), { forSale: {} });
    expect(screen.getByRole("dialog")).toHaveTextContent("Email and push are off, so no reminder can reach you.");
  });

  const booked = trip({ purchases: [hotel], hotel_cancellation: deadline });

  it("starts again from a deadline that changed somewhere else", async () => {
    open({ step: "deadline" }, booked, { forSale: {} });
    expect(screen.getByLabelText("Cutoff time")).toHaveValue("18:00");
    type("Cutoff time", "12:00");
    calls.saveCancellation.mockRejectedValueOnce(new ApiError(409, "Changed", "Changed.", "x/cancellation-changed"));
    onReload.mockResolvedValue(trip({ purchases: [hotel], hotel_cancellation: { ...deadline, time: "15:00:00", revision: "r2" } }));
    await press("Save deadline");
    expect(problem()).toBe("This deadline was changed somewhere else. Check it, then save again.");
    expect(screen.getByLabelText("Cutoff time")).toHaveValue("15:00");
    await press("Save deadline");
    expect(calls.saveCancellation).toHaveBeenLastCalledWith("t1", "p1", expect.objectContaining({ time: "15:00", revision: "r2" }));
  });

  const newer = trip({ purchases: [hotel], hotel_cancellation: { ...deadline, time: "15:00:00", revision: "r2" } });

  it("never saves over a deadline that arrived while the form was open", async () => {
    open({ step: "deadline" }, booked, { forSale: {} });
    type("Cutoff time", "12:00");
    arrive(newer);
    expect(screen.getByLabelText("Cutoff time")).toHaveValue("12:00");
    calls.saveCancellation.mockRejectedValueOnce(new ApiError(409, "Changed", "Changed.", "x/cancellation-changed"));
    onReload.mockResolvedValue(newer);
    await press("Save deadline");
    expect(calls.saveCancellation).toHaveBeenLastCalledWith("t1", "p1", expect.objectContaining({ time: "12:00", revision: "r1" }));
    expect(screen.getByLabelText("Cutoff time")).toHaveValue("15:00");
    await press("Remove deadline and reminders");
    arrive(trip({ purchases: [hotel], hotel_cancellation: { ...deadline, revision: "r3" } }));
    await press("Remove deadline");
    expect(calls.removeCancellation).toHaveBeenCalledWith("t1", "p1", "r2");
  });

  it("keeps what was typed when the newer deadline can't be read", async () => {
    open({ step: "deadline" }, booked, { forSale: {} });
    type("Cutoff time", "12:00");
    calls.saveCancellation.mockRejectedValueOnce(new ApiError(409, "Changed", "Changed.", "x/cancellation-changed"));
    onReload.mockResolvedValue(null);
    await press("Save deadline");
    expect(problem()).toBe("Changed.");
    expect(screen.getByLabelText("Cutoff time")).toHaveValue("12:00");
  });

  it("still tells the server when the purchase is gone from the page", async () => {
    open({ step: "deadline" }, booked, { forSale: {} });
    arrive(trip());
    calls.saveCancellation.mockRejectedValueOnce(new ApiError(404, "Gone", "That purchase is gone."));
    await press("Save deadline");
    expect(toast.error).toHaveBeenCalledWith("That purchase is gone.");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says nothing of the price alert, which a deadline doesn't move", async () => {
    open({ step: "deadline" }, booked, { forSale: {} });
    onReload.mockResolvedValue(trip({ purchases: [hotel], alert_adjustment: { reason: "Watching flights under $1." } }));
    await press("Save deadline");
    expect(toast.success).toHaveBeenCalledWith("Deadline saved", { description: undefined });
  });

  it("says on the page what failed after it was closed", async () => {
    const view = open({ step: "deadline" }, booked, { forSale: {} });
    let fail: (err: Error) => void = () => {};
    calls.saveCancellation.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await press("Save deadline");
    view.unmount();
    await act(async () => fail(new ApiError(500, "Oops", "Try later.")));
    expect(toast.error).toHaveBeenCalledWith("Try later.");
  });

  it("removes a deadline only after asking", async () => {
    open({ step: "deadline" }, booked, { forSale: {} });
    await press("Remove deadline and reminders");
    expect(screen.getByRole("dialog")).toHaveTextContent("Your hotel stays marked as bought.");
    await press("Keep deadline");
    await press("Remove deadline and reminders");
    await press("Remove deadline");
    expect(calls.removeCancellation).toHaveBeenCalledWith("t1", "p1", "r1");
    expect(onClose).toHaveBeenCalled();
  });

  it("gives up when the purchase is gone", async () => {
    open({ step: "deadline" }, booked, { forSale: {} });
    calls.saveCancellation.mockRejectedValue(new ApiError(404, "Gone", "Purchase not found."));
    await press("Save deadline");
    expect(toast.error).toHaveBeenCalledWith("Purchase not found.");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("undoing", () => {
  it("asks first, and says when the plan has no room", async () => {
    open({ step: "undo", kind: "hotel" }, trip({ purchases: [hotel], status: "paused" }), { forSale: {} });
    expect(screen.getByRole("dialog")).toHaveTextContent("any cancellation reminders. This trip stays paused.");
    calls.undoPurchase.mockRejectedValueOnce(new ApiError(409, "Full", "Your plan has no room for this trip."));
    await press("Undo purchase");
    expect(problem()).toBe("Your plan has no room for this trip.");
    calls.undoPurchase.mockRejectedValueOnce(new ApiError(404, "Gone", "Purchase not found."));
    await press("Undo purchase");
    expect(onClose).toHaveBeenCalledTimes(1);
    await press("Keep receipt");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("doesn't close what was opened after it", async () => {
    let done: () => void = () => {};
    calls.undoPurchase.mockReturnValue(new Promise<void>((resolve) => { done = resolve; }));
    const page = open({ step: "undo", kind: "hotel" }, trip({ purchases: [hotel] }), { forSale: {} });
    await press("Undo purchase");
    page.unmount();
    await act(async () => done());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Purchase removed", { description: undefined }));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("a bought side on the page", () => {
  const show = (over: Record<string, unknown>, deadlines = true) => {
    const onDeadline = jest.fn();
    render(<BoughtGroup trip={trip({ purchases: [hotel], ...over })} purchase={hotel} deadlines={deadlines} onUndo={jest.fn()} onDeadline={onDeadline} />);
    return onDeadline;
  };

  it("shows a saved deadline in the hotel's time, even with new ones switched off", async () => {
    const onDeadline = show({ hotel_cancellation: deadline }, false);
    const block = screen.getByTestId("cancellation-deadline");
    expect(block).toHaveTextContent("Cancel free until Sep 18, 6:00 PM GMT+2Europe/Berlin · Next reminder Sep 15");
    await press("Edit deadline & reminders");
    expect(onDeadline).toHaveBeenCalled();
  });

  it("says free cancellation ended once the cutoff passes on an open page", () => {
    jest.useFakeTimers({ now: Date.parse(deadline.cutoff_at) - 30_000 });
    const booked = trip({ purchases: [hotel], hotel_cancellation: deadline });
    render(<BoughtGroup trip={booked} purchase={hotel} deadlines onUndo={jest.fn()} onDeadline={jest.fn()} />);
    expect(screen.getByTestId("cancellation-deadline")).toHaveTextContent("Cancel free until Sep 18");
    act(() => void jest.advanceTimersByTime(60_000));
    expect(screen.getByTestId("cancellation-deadline")).toHaveTextContent("Free cancellation ended Sep 18");
  });

  it("offers a deadline only when one can be saved, and warns when no reminder can arrive", () => {
    show({}, false);
    expect(screen.queryByTestId("cancellation-deadline")).not.toBeInTheDocument();
    show({});
    expect(screen.getByRole("button", { name: "Add cancellation deadline" })).toBeInTheDocument();
    show({ hotel_cancellation: deadline, reminder_channels: [] });
    expect(screen.getAllByTestId("bought-hotel")[2]).toHaveTextContent("Turn one on in Settings.");
  });
});
