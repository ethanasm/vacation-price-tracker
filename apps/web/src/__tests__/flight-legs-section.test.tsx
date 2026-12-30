import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { FlightLegsSection } from "../components/trip-form/flight-legs-section";
import { TripDetailsSection } from "../components/trip-form/trip-details-section";
import { HotelPrefsSection } from "../components/trip-form/hotel-prefs-section";
import { ChatTripForm } from "../components/trip-form/chat-trip-form";
import { stayDates } from "../components/trip-form/validation";
import { useTripForm } from "../lib/hooks/use-trip-form";
import type { TripFormLeg } from "../components/trip-form/types";

jest.mock("../lib/api", () => ({ api: { locations: { search: () => [] } } }));

// The picker is a popover calendar; here it is a button that reports its date
// and picks the date after it.
jest.mock("../components/ui/date-picker", () => ({
  DatePicker: ({
    date,
    placeholder,
    onSelect,
  }: {
    date: Date | undefined;
    placeholder?: string;
    onSelect: (date: Date | undefined) => void;
  }) => (
    <button
      type="button"
      data-date={date ? date.toDateString() : ""}
      onClick={() => {
        const next = new Date(date ?? new Date());
        next.setDate(next.getDate() + 1);
        onSelect(next);
      }}
    >
      {placeholder}
    </button>
  ),
}));

jest.mock("../components/trip-form/collapsible-section", () => ({
  CollapsibleSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  ),
}));

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(0, 0, 0, 0);
  return d;
};

function MultiCityForm({ pickedPositions = [] }: Readonly<{ pickedPositions?: number[] }>) {
  const { formData, setters, errors } = useTripForm({
    name: "Japan",
    originAirport: "SFO",
    destinationCode: "NRT",
    departDate: day(10),
    returnDate: day(20),
  });
  const stay = stayDates(formData);
  return (
    <>
      <TripDetailsSection
        name={formData.name}
        originAirport={formData.originAirport}
        destinationCode={formData.destinationCode}
        isRoundTrip={formData.isRoundTrip}
        departDate={formData.departDate}
        returnDate={formData.returnDate}
        adults={formData.adults}
        errors={errors}
        onNameChange={setters.setName}
        onOriginAirportChange={setters.setOriginAirport}
        onDestinationCodeChange={setters.setDestinationCode}
        onIsRoundTripChange={setters.setIsRoundTrip}
        onDepartDateChange={setters.setDepartDate}
        onReturnDateChange={setters.setReturnDate}
        onAdultsChange={setters.setAdults}
        searchLocations={() => []}
        allowMultiCity
        tripType={formData.tripType}
        onTripTypeChange={setters.setTripType}
        legs={formData.legs}
        pickedPositions={pickedPositions}
        onLegChange={setters.setLeg}
        onLegBlur={setters.blurLeg}
        onAddLeg={setters.addLeg}
        onRemoveLeg={setters.removeLeg}
      />
      <HotelPrefsSection
        isOpen
        rooms="1"
        adultsPerRoom="2"
        travelers="1"
        roomSelectionMode="cheapest"
        roomTypes={[]}
        views={[]}
        minStarRating=""
        onToggle={() => {}}
        onRoomsChange={() => {}}
        onAdultsPerRoomChange={() => {}}
        onRoomSelectionModeChange={() => {}}
        onRoomTypesChange={() => {}}
        onViewsChange={() => {}}
        onMinStarRatingChange={() => {}}
        stay={
          formData.tripType === "multi_city"
            ? {
                checkIn: stay.checkIn,
                checkOut: stay.checkOut,
                error: errors.hotelDates,
                onCheckInChange: setters.setCheckIn,
                onCheckOutChange: setters.setCheckOut,
              }
            : undefined
        }
      />
    </>
  );
}

const dateOf = (label: string) =>
  within(screen.getByRole("group", { name: label })).getByRole("button").getAttribute("data-date");

function chooseMultiCity() {
  fireEvent.click(screen.getByRole("radio", { name: "Multi-city" }));
}

describe("Multi-city in the trip form", () => {
  it("starts with two rows", () => {
    render(<MultiCityForm />);
    chooseMultiCity();
    expect(screen.getByLabelText("Flight 1 from")).toHaveValue("SFO");
    expect(screen.getByLabelText("Flight 1 to")).toHaveValue("NRT");
    expect(screen.getByLabelText("Flight 2 from")).toHaveValue("NRT");
    expect(screen.getByLabelText("Flight 2 to")).toHaveValue("");
    expect(screen.queryByLabelText("Flight 3 from")).not.toBeInTheDocument();
    // The round-trip fields give way to the rows.
    expect(screen.queryByText("Return Date")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("From (Airport)")).not.toBeInTheDocument();
  });

  it("Add flight prefills From and the date from the row above and disappears at 6", () => {
    render(<MultiCityForm />);
    chooseMultiCity();
    fireEvent.change(screen.getByLabelText("Flight 2 to"), { target: { value: "KIX" } });
    fireEvent.click(within(screen.getByRole("group", { name: "Flight 2 date" })).getByRole("button"));
    fireEvent.click(screen.getByRole("button", { name: "Add flight" }));

    expect(screen.getByLabelText("Flight 3 from")).toHaveValue("KIX");
    expect(screen.getByLabelText("Flight 3 to")).toHaveValue("");
    expect(dateOf("Flight 3 date")).toBe(day(11).toDateString());

    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole("button", { name: "Add flight" }));
    expect(screen.getByRole("button", { name: "Add flight" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add flight" }));
    expect(screen.getByLabelText("Flight 6 from")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add flight" })).not.toBeInTheDocument();
  });

  it("the first row has no remove button and a two-row form has none", () => {
    render(<MultiCityForm />);
    chooseMultiCity();
    expect(screen.queryByRole("button", { name: /Remove flight/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add flight" }));
    expect(screen.queryByRole("button", { name: "Remove flight 1" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove flight 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove flight 3" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Remove flight 3" }));
    expect(screen.queryByLabelText("Flight 3 from")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove flight/ })).not.toBeInTheDocument();
  });

  it("shows a row's error under that row once focus leaves it, not while it is filled in", () => {
    render(<MultiCityForm />);
    chooseMultiCity();
    const to = screen.getByLabelText("Flight 1 to");
    fireEvent.focus(to);
    fireEvent.change(to, { target: { value: "SFO" } });
    expect(screen.queryByText("Pick two different airports")).toBeNull();
    fireEvent.blur(to, { relatedTarget: screen.getByLabelText("Flight 1 from") });
    expect(screen.queryByText("Pick two different airports")).toBeNull();
    fireEvent.blur(to, { relatedTarget: screen.getByLabelText("Trip Name") });
    expect(within(screen.getByTestId("flight-leg-0")).getByText("Pick two different airports")).toBeInTheDocument();
    expect(within(screen.getByTestId("flight-leg-1")).queryByText(/./, { selector: "[data-leg-error]" })).toBeNull();
  });

  it("the hotel stay follows the first and last flight dates", () => {
    render(<MultiCityForm />);
    expect(screen.queryByText("Check-in")).not.toBeInTheDocument();
    chooseMultiCity();
    expect(screen.getByText("Check-in")).toBeInTheDocument();
    expect(screen.getByText("Check-out")).toBeInTheDocument();
    // Both flights on one day: check out the day after.
    expect(dateOf("Check-in")).toBe(day(10).toDateString());
    expect(dateOf("Check-out")).toBe(day(11).toDateString());

    fireEvent.click(screen.getByRole("button", { name: "Add flight" }));
    act(() => {
      fireEvent.click(within(screen.getByRole("group", { name: "Flight 3 date" })).getByRole("button"));
    });
    expect(dateOf("Check-out")).toBe(day(11).toDateString());
    act(() => {
      fireEvent.click(within(screen.getByRole("group", { name: "Flight 3 date" })).getByRole("button"));
    });
    expect(dateOf("Check-out")).toBe(day(12).toDateString());

    fireEvent.click(within(screen.getByRole("group", { name: "Check-in" })).getByRole("button"));
    expect(dateOf("Check-in")).toBe(day(11).toDateString());
  });

  it("warns under an edited row that has a pick", () => {
    render(<MultiCityForm pickedPositions={[1]} />);
    chooseMultiCity();
    const warning = "Changing this flight clears your pick";
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Flight 2 to"), { target: { value: "KIX" } });
    expect(within(screen.getByTestId("flight-leg-1")).getByText(warning)).toBeInTheDocument();
  });

  it("warns under the row below when its From follows an edited To", () => {
    render(<MultiCityForm pickedPositions={[1]} />);
    chooseMultiCity();
    const warning = "Changing this flight clears your pick";
    fireEvent.change(screen.getByLabelText("Flight 1 to"), { target: { value: "HND" } });
    expect(screen.getByLabelText("Flight 2 from")).toHaveValue("HND");
    expect(within(screen.getByTestId("flight-leg-1")).getByText(warning)).toBeInTheDocument();
    expect(within(screen.getByTestId("flight-leg-0")).queryByText(warning)).not.toBeInTheDocument();
  });

  it("the chat form offers no Multi-city", () => {
    render(<ChatTripForm prefilled={{}} onSubmit={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.getByRole("radio", { name: "Round trip" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Multi-city" })).not.toBeInTheDocument();
  });
});

describe("FlightLegsSection", () => {
  const legs: TripFormLeg[] = [
    { origin: "SFO", destination: "SFO", date: day(10) },
    { origin: "SFO", destination: "KIX", date: day(14) },
    { origin: "KIX", destination: "SFO", date: day(12) },
  ];

  it("shows each validation message under its row", () => {
    render(
      <FlightLegsSection
        legs={legs}
        errors={["Pick two different airports", "Departure date cannot be in the past", "This flight is before the one above it"]}
        pickedPositions={[]}
        onChange={jest.fn()}
        onAdd={jest.fn()}
        onRemove={jest.fn()}
        searchLocations={() => []}
      />
    );
    expect(within(screen.getByTestId("flight-leg-0")).getByText("Pick two different airports")).toBeInTheDocument();
    expect(within(screen.getByTestId("flight-leg-1")).getByText("Departure date cannot be in the past")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("flight-leg-2")).getByText("This flight is before the one above it")
    ).toBeInTheDocument();
  });

  it("reports a row's blur only when focus leaves the row", () => {
    const onBlur = jest.fn();
    render(
      <>
        <FlightLegsSection
          legs={legs}
          pickedPositions={[]}
          onChange={jest.fn()}
          onBlur={onBlur}
          onAdd={jest.fn()}
          onRemove={jest.fn()}
          searchLocations={() => []}
        />
        <div data-radix-popper-content-wrapper="">
          <button type="button">May 5</button>
        </div>
      </>
    );
    const from = screen.getByLabelText("Flight 2 from");
    fireEvent.blur(from, { relatedTarget: screen.getByLabelText("Flight 2 to") });
    fireEvent.blur(from, { relatedTarget: screen.getByRole("button", { name: "May 5" }) });
    expect(onBlur).not.toHaveBeenCalled();
    fireEvent.blur(from, { relatedTarget: screen.getByLabelText("Flight 3 from") });
    expect(onBlur).toHaveBeenCalledWith(1);
  });

  it("a blur with nowhere to go is not leaving the row", () => {
    // Picking an airport blurs the input itself (keyboard Enter, or a tap in
    // Safari, where a button takes no focus), with no next element.
    const onBlur = jest.fn();
    render(
      <FlightLegsSection
        legs={legs}
        pickedPositions={[]}
        onChange={jest.fn()}
        onBlur={onBlur}
        onAdd={jest.fn()}
        onRemove={jest.fn()}
        searchLocations={() => []}
      />
    );
    fireEvent.blur(screen.getByLabelText("Flight 1 from"), { relatedTarget: null });
    expect(onBlur).not.toHaveBeenCalled();
  });

  it("reports changes, adds and removes by index", () => {
    const onChange = jest.fn();
    const onAdd = jest.fn();
    const onRemove = jest.fn();
    render(
      <FlightLegsSection
        legs={legs}
        pickedPositions={[]}
        onChange={onChange}
        onAdd={onAdd}
        onRemove={onRemove}
        searchLocations={() => []}
      />
    );
    fireEvent.change(screen.getByLabelText("Flight 2 from"), { target: { value: "nrt" } });
    expect(onChange).toHaveBeenCalledWith(1, { ...legs[1], origin: "nrt" });
    fireEvent.click(within(screen.getByRole("group", { name: "Flight 1 date" })).getByRole("button"));
    expect(onChange).toHaveBeenCalledWith(0, { ...legs[0], date: day(11) });
    fireEvent.click(screen.getByRole("button", { name: "Remove flight 3" }));
    expect(onRemove).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: "Add flight" }));
    expect(onAdd).toHaveBeenCalled();
  });
});
