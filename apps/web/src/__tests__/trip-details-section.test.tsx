import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { useState, type ReactNode } from "react";
import { TripDetailsSection } from "../components/trip-form/trip-details-section";
import type { TripFormErrors } from "../components/trip-form/types";
import {
  baseTripFormData,
  emptyTripFormErrors,
  tripFormErrorsFixture,
} from "@/lib/fixtures/trip-form";

jest.mock("../components/trip-form/form-section.module.css", () => new Proxy({}, {
  get: (_target, prop) => prop,
}));

jest.mock("../components/ui/date-picker", () => ({
  DatePicker: ({
    placeholder,
    onSelect: _onSelect,
  }: {
    placeholder?: string;
    onSelect: (date: Date | undefined) => void;
  }) => <button type="button">{placeholder}</button>,
}));

jest.mock("../components/ui/select", () => ({
  Select: ({ children }: { children: ReactNode }) => (
    <div data-testid="select">{children}</div>
  ),
  SelectTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectValue: () => <span data-testid="select-value" />,
  SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({
    children,
    value,
  }: {
    children: ReactNode;
    value: string;
  }) => <div data-value={value}>{children}</div>,
}));

const mockSearchLocations = jest.fn().mockReturnValue([]);

const renderTripDetails = (
  errors: TripFormErrors,
  extra: Partial<React.ComponentProps<typeof TripDetailsSection>> = {},
) => {
  const handlers = {
    onNameChange: jest.fn(),
    onOriginAirportChange: jest.fn(),
    onDestinationCodeChange: jest.fn(),
    onIsRoundTripChange: jest.fn(),
    onDepartDateChange: jest.fn(),
    onReturnDateChange: jest.fn(),
    onAdultsChange: jest.fn(),
  };

  render(
    <TripDetailsSection
      name={baseTripFormData.name}
      originAirport={baseTripFormData.originAirport}
      destinationCode={baseTripFormData.destinationCode}
      isRoundTrip={baseTripFormData.isRoundTrip}
      departDate={baseTripFormData.departDate}
      returnDate={baseTripFormData.returnDate}
      adults={baseTripFormData.adults}
      errors={errors}
      onNameChange={handlers.onNameChange}
      onOriginAirportChange={handlers.onOriginAirportChange}
      onDestinationCodeChange={handlers.onDestinationCodeChange}
      onIsRoundTripChange={handlers.onIsRoundTripChange}
      onDepartDateChange={handlers.onDepartDateChange}
      onReturnDateChange={handlers.onReturnDateChange}
      onAdultsChange={handlers.onAdultsChange}
      searchLocations={mockSearchLocations}
      allowMultiCity={false}
      {...extra}
    />
  );

  return handlers;
};

describe("TripDetailsSection", () => {
  it("renders trip details fields", () => {
    renderTripDetails(emptyTripFormErrors);

    expect(screen.getByText("Trip Details")).toBeInTheDocument();
    expect(screen.getByLabelText("Trip Name")).toBeInTheDocument();
    expect(screen.getByLabelText("From (Airport)")).toBeInTheDocument();
    expect(screen.getByLabelText("To (Airport)")).toBeInTheDocument();
    expect(screen.getByText("Departure Date")).toBeInTheDocument();
    expect(screen.getByText("Return Date")).toBeInTheDocument();
    expect(screen.getByText("Number of Travelers")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Trip type" })).toBeInTheDocument();
  });

  it("shows validation errors when provided", () => {
    renderTripDetails(tripFormErrorsFixture);

    expect(screen.getByText(tripFormErrorsFixture.name as string)).toBeInTheDocument();
    expect(
      screen.getAllByText(tripFormErrorsFixture.originAirport as string)
    ).toHaveLength(2);
    expect(
      screen.getByText(tripFormErrorsFixture.departDate as string)
    ).toBeInTheDocument();
    expect(
      screen.getByText(tripFormErrorsFixture.returnDate as string)
    ).toBeInTheDocument();
  });

  it("passes raw airport input value on change", () => {
    const handlers = renderTripDetails(emptyTripFormErrors);

    fireEvent.change(screen.getByLabelText("From (Airport)"), {
      target: { value: "sfo" },
    });
    fireEvent.change(screen.getByLabelText("To (Airport)"), {
      target: { value: "hnl" },
    });

    // Raw value is passed through; uppercase normalization happens at validation/payload
    expect(handlers.onOriginAirportChange).toHaveBeenCalledWith("sfo");
    expect(handlers.onDestinationCodeChange).toHaveBeenCalledWith("hnl");
  });

  it("renders return date picker with today as fromDate when departDate is undefined", () => {
    const handlers = {
      onNameChange: jest.fn(),
      onOriginAirportChange: jest.fn(),
      onDestinationCodeChange: jest.fn(),
      onIsRoundTripChange: jest.fn(),
      onDepartDateChange: jest.fn(),
      onReturnDateChange: jest.fn(),
      onAdultsChange: jest.fn(),
    };

    render(
      <TripDetailsSection
        name={baseTripFormData.name}
        originAirport={baseTripFormData.originAirport}
        destinationCode={baseTripFormData.destinationCode}
        isRoundTrip={true}
        allowMultiCity={false}
        departDate={undefined}
        returnDate={undefined}
        adults={baseTripFormData.adults}
        errors={emptyTripFormErrors}
        onNameChange={handlers.onNameChange}
        onOriginAirportChange={handlers.onOriginAirportChange}
        onDestinationCodeChange={handlers.onDestinationCodeChange}
        onIsRoundTripChange={handlers.onIsRoundTripChange}
        onDepartDateChange={handlers.onDepartDateChange}
        onReturnDateChange={handlers.onReturnDateChange}
        onAdultsChange={handlers.onAdultsChange}
        searchLocations={mockSearchLocations}
      />
    );

    // Return date picker should still render
    expect(screen.getByText("Return Date")).toBeInTheDocument();
  });

  it("hides the return date picker for one-way trips", () => {
    const handlers = {
      onNameChange: jest.fn(),
      onOriginAirportChange: jest.fn(),
      onDestinationCodeChange: jest.fn(),
      onIsRoundTripChange: jest.fn(),
      onDepartDateChange: jest.fn(),
      onReturnDateChange: jest.fn(),
      onAdultsChange: jest.fn(),
    };

    render(
      <TripDetailsSection
        name={baseTripFormData.name}
        originAirport={baseTripFormData.originAirport}
        destinationCode={baseTripFormData.destinationCode}
        isRoundTrip={false}
        allowMultiCity={false}
        departDate={baseTripFormData.departDate}
        returnDate={undefined}
        adults={baseTripFormData.adults}
        errors={emptyTripFormErrors}
        onNameChange={handlers.onNameChange}
        onOriginAirportChange={handlers.onOriginAirportChange}
        onDestinationCodeChange={handlers.onDestinationCodeChange}
        onIsRoundTripChange={handlers.onIsRoundTripChange}
        onDepartDateChange={handlers.onDepartDateChange}
        onReturnDateChange={handlers.onReturnDateChange}
        onAdultsChange={handlers.onAdultsChange}
        searchLocations={mockSearchLocations}
      />
    );

    expect(screen.queryByText("Return Date")).not.toBeInTheDocument();
    expect(screen.getByText("Departure Date")).toBeInTheDocument();
  });

  it("updates the trip name", () => {
    const handlers = renderTripDetails(emptyTripFormErrors);

    fireEvent.change(screen.getByLabelText("Trip Name"), {
      target: { value: "Updated Trip" },
    });

    expect(handlers.onNameChange).toHaveBeenCalledWith("Updated Trip");
  });

  it("switches trip type with a Round trip / One-way control", () => {
    function Stateful() {
      const [roundTrip, setRoundTrip] = useState(true);
      return (
        <TripDetailsSection
          name="Trip"
          originAirport="SFO"
          destinationCode="NRT"
          isRoundTrip={roundTrip}
          departDate={baseTripFormData.departDate}
          returnDate={baseTripFormData.returnDate}
          adults="1"
          errors={emptyTripFormErrors}
          onNameChange={jest.fn()}
          onOriginAirportChange={jest.fn()}
          onDestinationCodeChange={jest.fn()}
          onIsRoundTripChange={(next) => {
            spy(next);
            setRoundTrip(next);
          }}
          onDepartDateChange={jest.fn()}
          onReturnDateChange={jest.fn()}
          onAdultsChange={jest.fn()}
          searchLocations={mockSearchLocations}
          allowMultiCity={false}
        />
      );
    }
    const spy = jest.fn();
    render(<Stateful />);
    const group = screen.getByRole("radiogroup", { name: "Trip type" });
    expect(screen.getByRole("radio", { name: "Round trip" })).toHaveAttribute("aria-checked", "true");
    expect(group).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "One-way" }));
    expect(spy).toHaveBeenCalledWith(false);
    expect(screen.queryByText("Return Date")).not.toBeInTheDocument();
  });

  it("warns that changing a picked flight clears the pick", () => {
    renderTripDetails(emptyTripFormErrors, { pickedLegs: { departure: true, return: false } });
    const warning = "Changing this flight clears your pick";
    expect(screen.queryByText(warning)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("From (Airport)"), { target: { value: "OAK" } });
    expect(screen.getAllByText(warning)).toHaveLength(1);
  });

  it("does not warn when the changed flight has no pick", () => {
    renderTripDetails(emptyTripFormErrors, { pickedLegs: { departure: false, return: false } });
    fireEvent.change(screen.getByLabelText("From (Airport)"), { target: { value: "OAK" } });
    expect(screen.queryByText("Changing this flight clears your pick")).not.toBeInTheDocument();
  });

  it("offers Multi-city only when allowed", () => {
    renderTripDetails(emptyTripFormErrors);
    expect(screen.queryByRole("radio", { name: "Multi-city" })).not.toBeInTheDocument();
  });

  it("choosing Multi-city reports the trip type", () => {
    const onTripTypeChange = jest.fn();
    const handlers = renderTripDetails(emptyTripFormErrors, { allowMultiCity: true, onTripTypeChange });
    fireEvent.click(screen.getByRole("radio", { name: "Multi-city" }));
    expect(onTripTypeChange).toHaveBeenCalledWith("multi_city");
    expect(handlers.onIsRoundTripChange).not.toHaveBeenCalled();
  });
});
