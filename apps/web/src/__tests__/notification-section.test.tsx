import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { NotificationSection } from "../components/trip-form/notification-section";
import type { TripFormErrors } from "../components/trip-form/types";
import {
  baseTripFormData,
  emptyTripFormErrors,
  tripFormErrorsFixture,
} from "@/lib/fixtures/trip-form";

jest.mock("../components/trip-form/notification-section.module.css", () => new Proxy({}, {
  get: (_target, prop) => prop,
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

const renderNotification = (
  errors: TripFormErrors,
  emailEnabled = true,
  props: { thresholdType?: string; trackHotels?: boolean; adjustmentReason?: string } = {}
) => {
  const handlers = {
    onThresholdTypeChange: jest.fn(),
    onThresholdValueChange: jest.fn(),
    onEmailEnabledChange: jest.fn(),
  };

  render(
    <NotificationSection
      thresholdType={baseTripFormData.notificationPrefs.thresholdType}
      thresholdValue={baseTripFormData.notificationPrefs.thresholdValue}
      emailEnabled={emailEnabled}
      trackFlights
      trackHotels
      errors={errors}
      {...props}
      onThresholdTypeChange={handlers.onThresholdTypeChange}
      onThresholdValueChange={handlers.onThresholdValueChange}
      onEmailEnabledChange={handlers.onEmailEnabledChange}
    />
  );

  return handlers;
};

describe("NotificationSection", () => {
  it("says when the alert is on a side the trip doesn't track", () => {
    renderNotification(emptyTripFormErrors, true, { thresholdType: "hotel_total", trackHotels: false });
    expect(screen.getByRole("status")).toHaveTextContent(
      "This trip doesn't track hotels, so this alert won't go off."
    );
  });

  it("leaves that to the purchase's own reason once a side is bought", () => {
    renderNotification(emptyTripFormErrors, true, {
      thresholdType: "hotel_total",
      trackHotels: false,
      adjustmentReason: "Off: the hotel is booked.",
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("Off: the hotel is booked.")).toBeInTheDocument();
  });

  it("renders the alert controls", () => {
    renderNotification(emptyTripFormErrors);

    expect(screen.getByText("Price Alerts")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Tell me when the price drops" })).toBeChecked();
    expect(screen.getByText("Price to watch")).toBeInTheDocument();
    expect(screen.getByLabelText("Alert me below (optional)")).toHaveValue("1000");
    expect(screen.queryByText(/sms/i)).not.toBeInTheDocument();
  });

  it("hides the price while the alert is off, and turns it on", () => {
    const handlers = renderNotification(emptyTripFormErrors, false);

    expect(screen.queryByLabelText("Alert me below (optional)")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Tell me when the price drops" }));
    expect(handlers.onEmailEnabledChange).toHaveBeenCalledWith(true);
  });

  it("shows threshold validation errors", () => {
    renderNotification(tripFormErrorsFixture);

    expect(
      screen.getByText(tripFormErrorsFixture.thresholdValue as string)
    ).toBeInTheDocument();
    const field = screen.getByPlaceholderText("Any drop");
    expect(field).toBeInvalid();
    expect(field).toHaveAccessibleDescription(expect.stringContaining(tripFormErrorsFixture.thresholdValue as string));
  });

  it("updates the threshold value", () => {
    const handlers = renderNotification(emptyTripFormErrors);

    fireEvent.change(screen.getByPlaceholderText("Any drop"), {
      target: { value: "2500" },
    });

    expect(handlers.onThresholdValueChange).toHaveBeenCalledWith("2500");
  });
});
