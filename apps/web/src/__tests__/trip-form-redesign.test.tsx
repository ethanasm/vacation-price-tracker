/**
 * Wayfinding restyle of the trip form (P2-E): the inventory's fields, defaults
 * and validation copy survive, Hotel Preferences opens while its required city
 * is empty, a bought side dims its preferences, and the tag remove button keeps
 * its 32 by 44 exception.
 */
import fs from "node:fs";
import path from "node:path";
import { render, renderHook, screen } from "@testing-library/react";
import {
  FlightPrefsSection,
  HotelPrefsSection,
  NotificationSection,
  TripDetailsSection,
} from "../components/trip-form";
import { useRevealHotelCity } from "../components/trip-form/hotel-prefs-section";
import { trackingBadge } from "../components/trip-form/tracking-badge";
import { validateTripForm } from "../components/trip-form/validation";
import { useTripForm } from "../lib/hooks/use-trip-form";
import type { Purchase } from "../lib/api";

const noop = () => {};

function renderForm(purchase: Purchase | null = null) {
  const { result } = renderHook(() => useTripForm());
  const f = result.current.formData;
  render(
    <form>
      <TripDetailsSection
        name={f.name}
        originAirport={f.originAirport}
        destinationCode={f.destinationCode}
        isRoundTrip={f.isRoundTrip}
        departDate={f.departDate}
        returnDate={f.returnDate}
        adults={f.adults}
        errors={{}}
        onNameChange={noop}
        onOriginAirportChange={noop}
        onDestinationCodeChange={noop}
        onIsRoundTripChange={noop}
        onDepartDateChange={noop}
        onReturnDateChange={noop}
        onAdultsChange={noop}
        searchLocations={() => []}
        allowMultiCity={false}
      />
      <FlightPrefsSection
        isOpen
        trackEnabled={purchase ? false : f.trackFlights}
        purchase={purchase}
        cabin={f.flightPrefs.cabin}
        stopsMode={f.flightPrefs.stopsMode}
        airlines={["UA"]}
        onToggle={noop}
        onCabinChange={noop}
        onStopsModeChange={noop}
        onAirlinesChange={noop}
      />
      <HotelPrefsSection
        isOpen
        trackEnabled={f.trackHotels}
        rooms={f.hotelPrefs.rooms}
        adultsPerRoom={f.hotelPrefs.adultsPerRoom}
        travelers={f.adults}
        roomSelectionMode={f.hotelPrefs.roomSelectionMode}
        roomTypes={[]}
        views={[]}
        minStarRating={f.hotelPrefs.minStarRating}
        cityError="City is required when tracking hotel prices"
        onToggle={noop}
        onRoomsChange={noop}
        onAdultsPerRoomChange={noop}
        onRoomSelectionModeChange={noop}
        onRoomTypesChange={noop}
        onViewsChange={noop}
        onMinStarRatingChange={noop}
      />
      <NotificationSection
        thresholdType={f.notificationPrefs.thresholdType}
        thresholdValue={f.notificationPrefs.thresholdValue}
        emailEnabled={f.notificationPrefs.emailEnabled}
        trackFlights
        trackHotels
        errors={{ thresholdValue: "Enter a price above $0, or leave it blank" }}
        onThresholdTypeChange={noop}
        onThresholdValueChange={noop}
        onEmailEnabledChange={noop}
      />
    </form>,
  );
}

describe("trip form inventory", () => {
  it("keeps every field, placeholder, hint and default", () => {
    renderForm();
    for (const heading of ["Trip Details", "Flight Preferences", "Hotel Preferences", "Price Alerts"]) {
      expect(screen.getByRole("heading", { name: new RegExp(heading) })).toBeInTheDocument();
    }
    for (const label of [
      "Trip Name",
      "From (Airport)",
      "To (Airport)",
      "Number of Travelers",
      "Cabin Class",
      "Stops",
      "Preferred Airlines",
      "City",
      "Rooms",
      "Adults per Room",
      "Room Selection",
      "Preferred Room Types",
      "Preferred Views",
      "Minimum Star Rating",
      "Price to watch",
      "Alert me below (optional)",
    ]) {
      expect(screen.getAllByText(label, { selector: "label" }).length).toBeGreaterThan(0);
    }
    // Both dates open one calendar, so their names are on the buttons.
    expect(screen.getByRole("button", { name: "Select departure" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Select return" })).toBeInTheDocument();
    // The trip type switch sits above the route with no visible label, named for screen readers.
    expect(screen.getByRole("radiogroup", { name: "Trip type" })).toBeInTheDocument();
    expect(screen.getByPlaceholderText("e.g., Summer Hawaii Vacation")).toHaveAttribute("maxLength", "100");
    expect(screen.getAllByPlaceholderText("Search airports...")).toHaveLength(2);
    expect(screen.getByPlaceholderText("e.g., Downtown Orlando, Waikiki")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("e.g., King, Suite, Studio")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("e.g., Ocean, City, Garden")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Any drop")).toBeInTheDocument();
    for (const hint of [
      "Enter 2-letter airline codes, press Enter to add",
      "Used instead of the destination airport when searching for hotels.",
      "Hotels below this star rating are excluded from tracking.",
      "Leave blank to hear about any drop.",
    ]) {
      expect(screen.getByText(hint)).toBeInTheDocument();
    }
    // Defaults: round trip, 1 adult, economy, any stops, both sides tracked, alert on.
    expect(screen.getByRole("radio", { name: "Round trip" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getAllByText("1 Adult").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Economy" })).toHaveAttribute("aria-pressed", "true");
    for (const cabin of ["Premium Economy", "Business", "First Class"]) {
      expect(screen.getByRole("button", { name: cabin })).toHaveAttribute("aria-pressed", "false");
    }
    expect(screen.getAllByText("Any number of stops").length).toBeGreaterThan(0);
    expect(screen.getByRole("checkbox", { name: "Track Flight Prices" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Track Hotel Prices" })).toBeChecked();
    expect(screen.getAllByText("Cheapest available").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Any rating").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Total trip price").length).toBeGreaterThan(0);
    expect(screen.getByRole("switch", { name: "Tell me when the price drops" })).toBeChecked();
    expect(screen.getByText("City is required when tracking hotel prices")).toBeInTheDocument();
    expect(screen.getByText("Enter a price above $0, or leave it blank")).toBeInTheDocument();
  });

  it("keeps the validation copy", () => {
    const { result } = renderHook(() => useTripForm());
    const data = result.current.formData;
    const errors = validateTripForm({
      ...data,
      name: "",
      originAirport: "X",
      departDate: new Date(),
      returnDate: new Date(2020, 0, 1),
      hotelPrefs: { ...data.hotelPrefs, city: "" },
      notificationPrefs: { ...data.notificationPrefs, emailEnabled: true, thresholdValue: "-5" },
    });
    expect(errors).toMatchObject({
      name: "Trip name is required",
      originAirport: "Enter a valid 3-letter airport code",
      returnDate: "Return date must be after departure",
      hotelCity: "City is required when tracking hotel prices",
      thresholdValue: "Enter a price above $0, or leave it blank",
    });
  });

  it("names its switches and checkboxes through their visible labels", () => {
    renderForm();
    for (const control of [...screen.getAllByRole("switch"), ...screen.getAllByRole("checkbox")]) {
      const labelledBy = control.getAttribute("aria-labelledby") ?? "";
      expect(document.getElementById(labelledBy)?.textContent).toBeTruthy();
    }
  });
});

describe("bought side", () => {
  const purchase: Purchase = {
    id: "p1",
    kind: "flight",
    label: "Delta DL100",
    price: "640.00",
    purchased_on: "2026-12-05",
  } as Purchase;

  it("shows its record with Undo and dims its preferences", () => {
    renderForm(purchase);
    expect(screen.getByTestId("purchase-record-flight")).toBeInTheDocument();
    expect(screen.getByTestId("purchase-undo-flight")).toHaveTextContent("Undo");
    expect(screen.queryByRole("checkbox", { name: "Track Flight Prices" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Flight Preferences.*Flights bought/ })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Cabin Class" }).closest("[aria-disabled]")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("maps each side state to a chip", () => {
    expect(trackingBadge("Hotel booked", false)).toMatchObject({ badge: "Hotel booked", badgeKind: "done" });
    expect(trackingBadge(null, true)).toEqual({ badge: "Tracked", badgeKind: "near" });
    expect(trackingBadge(null, false)).toEqual({ badge: "Not tracked", badgeKind: "paused" });
  });
});

describe("useRevealHotelCity (W-FORM-1)", () => {
  it("opens Hotel Preferences while hotel tracking is on and the city is empty", () => {
    const setOpen = jest.fn();
    renderHook(() => useRevealHotelCity({ trackHotels: true, city: " ", isOpen: false, setOpen }));
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it.each([
    { trackHotels: false, city: "", isOpen: false },
    { trackHotels: true, city: "Kona", isOpen: false },
    { trackHotels: true, city: "", isOpen: true },
  ])("leaves the section alone otherwise (%o)", (props) => {
    const setOpen = jest.fn();
    renderHook(() => useRevealHotelCity({ ...props, setOpen }));
    expect(setOpen).not.toHaveBeenCalled();
  });

  it("lets the user collapse the section while the city is still empty", () => {
    const setOpen = jest.fn();
    const { rerender } = renderHook((isOpen: boolean) =>
      useRevealHotelCity({ trackHotels: true, city: "", isOpen, setOpen }),
    { initialProps: false });
    expect(setOpen).toHaveBeenCalledTimes(1);
    rerender(true);
    rerender(false); // the user collapsed it
    expect(setOpen).toHaveBeenCalledTimes(1);
  });

  it("opens again when the city is cleared after being filled", () => {
    const setOpen = jest.fn();
    const { rerender } = renderHook((city: string) =>
      useRevealHotelCity({ trackHotels: true, city, isOpen: false, setOpen }),
    { initialProps: "Kona" });
    expect(setOpen).not.toHaveBeenCalled();
    rerender("");
    expect(setOpen).toHaveBeenCalledWith(true);
  });
});

describe("tag input remove button", () => {
  it("is 32 wide by 44 high, the one allowed exception to the 44 rule", () => {
    const css = fs.readFileSync(
      path.join(__dirname, "..", "components", "trip-form", "tag-input.module.css"),
      "utf8",
    );
    const rule = /\.tagRemove\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/(^|\s)width:\s*32px;/);
    expect(rule).toMatch(/(^|\s)height:\s*44px;/);
  });
});
