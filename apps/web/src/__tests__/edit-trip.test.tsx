import { render, screen, waitFor, act, fireEvent } from "@testing-library/react";
import { Suspense } from "react";
import { toast } from "sonner";
import { validateDepartDate } from "@/components/trip-form/validation";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

// All jest.mock calls are hoisted - define mock data inside factory functions

// Mock next/navigation
const mockRouterPush = jest.fn();
const mockRouterBack = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockRouterPush,
    back: mockRouterBack,
  }),
}));

// Mock sonner
jest.mock("sonner", () => ({
  toast: {
    success: jest.fn(),
    error: jest.fn(),
  },
}));

// Get references to the mock functions
const mockToastSuccess = toast.success as jest.Mock;
const mockToastError = toast.error as jest.Mock;

// Fixture trip dates are computed relative to "today" so the form's date
// validation (no past dates, within MAX_DATE_DAYS_OUT) keeps passing over time.
// Hardcoded dates rot: once they slip into the past the Save button stays
// disabled (isValid=false) and every submission test fails.
const futureDateStr = (daysOut: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + daysOut);
  return d.toISOString().split("T")[0];
};

// Mock CSS modules
jest.mock("../app/trips/[tripId]/edit/page.module.css", () =>
  new Proxy(
    {},
    {
      get: (_target, prop) => prop,
    }
  )
);

// Mock the form components to simplify testing
jest.mock("../components/trip-form", () => ({
  TripDetailsSection: ({
    name,
    onNameChange,
    searchLocations,
  }: {
    name: string;
    onNameChange: (v: string) => void;
    searchLocations: (query: string) => Promise<unknown[]>;
  }) => (
    <div data-testid="trip-details-section">
      <input
        data-testid="name-input"
        value={name}
        onChange={(e) => onNameChange(e.target.value)}
      />
      <button
        type="button"
        data-testid="search-locations-trigger"
        onClick={() => searchLocations("test query")}
      >
        Search
      </button>
    </div>
  ),
  FlightPrefsSection: ({ isOpen, onToggle }: { isOpen: boolean; onToggle: () => void }) => (
    <div data-testid="flight-prefs-section" data-open={isOpen}>
      <button type="button" data-testid="flight-prefs-toggle" onClick={onToggle}>
        Toggle Flight Prefs
      </button>
    </div>
  ),
  HotelPrefsSection: ({ isOpen, onToggle }: { isOpen: boolean; onToggle: () => void }) => (
    <div data-testid="hotel-prefs-section" data-open={isOpen}>
      <button type="button" data-testid="hotel-prefs-toggle" onClick={onToggle}>
        Toggle Hotel Prefs
      </button>
    </div>
  ),
  NotificationSection: () => (
    <div data-testid="notification-section">Notification</div>
  ),
  RemovedOffersSection: ({
    tripId,
    offers,
    onRestored,
  }: {
    tripId: string;
    offers: Array<{ id: string; label: string }>;
    onRestored: () => void;
  }) => (
    <div data-testid="removed-offers-section" data-trip-id={tripId}>
      {offers.map((o) => (
        <span key={o.id}>{o.label}</span>
      ))}
      <button type="button" data-testid="removed-offers-restored" onClick={onRestored}>
        Restored
      </button>
    </div>
  ),
}));

// Mock the API
const mockUpdateTrip = jest.fn();
const mockGetDetails = jest.fn();
const mockSearchLocations = jest.fn().mockResolvedValue([]);

jest.mock("../lib/api", () => {
  // Define ApiError inside the factory function to avoid hoisting issues
  class ApiError extends Error {
    status: number;
    detail: string;
    constructor(status: number, message: string, detail?: string) {
      super(message);
      this.status = status;
      this.detail = detail || message;
    }
  }
  return {
    api: {
      locations: {
        search: () => mockSearchLocations(),
      },
      trips: {
        update: (...args: unknown[]) => mockUpdateTrip(...args),
        getDetails: (...args: unknown[]) => mockGetDetails(...args),
      },
    },
    ApiError: ApiError,
  };
});

// Import ApiError for use in tests
import { ApiError } from "../lib/api";

// Import after mocks
import EditTripPage from "../app/trips/[tripId]/edit/page";

function TestWrapper({ tripId }: { tripId: string }) {
  const paramsPromise = Promise.resolve({ tripId });

  return (
    <Suspense fallback={<div>Loading...</div>}>
      <EditTripPage params={paramsPromise} />
    </Suspense>
  );
}

describe("EditTripPage", () => {
  // Suppress React's act() warnings for async state updates in form submission tests
  // These warnings are spurious - the tests are correct but React warns about state updates
  // that occur in promise callbacks which can't be wrapped in act()
  const originalConsoleError = console.error;

  beforeAll(() => {
    console.error = (...args: unknown[]) => {
      const message = String(args[0]);
      if (message.includes("not wrapped in act")) {
        return;
      }
      originalConsoleError.apply(console, args);
    };
  });

  afterAll(() => {
    console.error = originalConsoleError;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateTrip.mockResolvedValue({ data: {} });
    mockGetDetails.mockImplementation((tripId: string) => {
      const baseTrip = {
        id: tripId,
        name: "Test Vacation",
        origin_airport: "SFO",
        destination_code: "LAX",
        depart_date: futureDateStr(30),
        return_date: futureDateStr(37),
        is_round_trip: true,
        adults: 2,
        status: "active",
        current_flight_price: "500.00",
        current_hotel_price: "700.00",
        total_price: "1200.00",
        last_refreshed: "2026-01-21T10:30:00Z",
        flight_prefs: {
          cabin: "business",
          stops_mode: "nonstop",
          airlines: ["UA", "DL"],
        },
        hotel_prefs: {
          rooms: 2,
          adults_per_room: 2,
          city: "Orlando",
          room_selection_mode: "preferred",
          preferred_room_types: ["King"],
          preferred_views: ["Ocean"],
        },
        notification_prefs: {
          threshold_type: "trip_total",
          threshold_value: "1000",
          email_enabled: true,
        },
        created_at: "2026-01-15T10:00:00Z",
        updated_at: "2026-01-20T15:30:00Z",
      };

      if (tripId === "trip-without-prefs") {
        return Promise.resolve({
          data: {
            trip: {
              ...baseTrip,
              id: "trip-without-prefs",
              name: "Basic Trip",
              origin_airport: "JFK",
              destination_code: "MIA",
              depart_date: futureDateStr(45),
              return_date: futureDateStr(52),
              adults: 1,
              current_flight_price: null,
              current_hotel_price: null,
              total_price: null,
              last_refreshed: null,
              flight_prefs: null,
              hotel_prefs: null,
              notification_prefs: null,
            },
            price_history: [],
          },
        });
      }

      if (tripId === "non-existent") {
        return Promise.reject(new ApiError(404, "Trip not found"));
      }

      if (tripId === "throw-api-error") {
        return Promise.reject(new ApiError(500, "Server Error", "Database unavailable"));
      }

      if (tripId === "throw-generic-error") {
        return Promise.reject(new Error("Network connection failed"));
      }

      return Promise.resolve({
        data: {
          trip: baseTrip,
          price_history: [],
        },
      });
    });
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
    mockRouterPush.mockClear();
  });

  describe("loading state", () => {
    it("shows loading state initially", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      // Initially shows loading (briefly)
      // Then loads the trip
      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });
    });
  });

  describe("error state", () => {
    it("shows error state when trip not found", async () => {
      await act(async () => {
        render(<TestWrapper tripId="non-existent" />);
      });

      await waitFor(() => {
        expect(screen.getByText("Trip not found")).toBeInTheDocument();
      });
    });

    it("shows back button in error state", async () => {
      await act(async () => {
        render(<TestWrapper tripId="non-existent" />);
      });

      await waitFor(() => {
        expect(screen.getByText("Back to trips")).toBeInTheDocument();
      });
    });
  });

  describe("rendering", () => {
    it("renders edit form with trip name", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
        expect(
          screen.getByText('Update settings for "Test Vacation"')
        ).toBeInTheDocument();
      });
    });

    it("renders all form sections", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByTestId("trip-details-section")).toBeInTheDocument();
        expect(screen.getByTestId("flight-prefs-section")).toBeInTheDocument();
        expect(screen.getByTestId("hotel-prefs-section")).toBeInTheDocument();
        expect(screen.getByTestId("notification-section")).toBeInTheDocument();
      });
    });

    it("pre-populates form with existing trip data", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        const nameInput = screen.getByTestId("name-input");
        expect(nameInput).toHaveValue("Test Vacation");
      });
    });

    it("opens flight prefs section when trip has flight prefs", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        const flightPrefs = screen.getByTestId("flight-prefs-section");
        expect(flightPrefs).toHaveAttribute("data-open", "true");
      });
    });

    it("opens hotel prefs section when trip has hotel prefs", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        const hotelPrefs = screen.getByTestId("hotel-prefs-section");
        expect(hotelPrefs).toHaveAttribute("data-open", "true");
      });
    });

    it("keeps sections closed when trip has no prefs", async () => {
      await act(async () => {
        render(<TestWrapper tripId="trip-without-prefs" />);
      });

      await waitFor(() => {
        const flightPrefs = screen.getByTestId("flight-prefs-section");
        const hotelPrefs = screen.getByTestId("hotel-prefs-section");
        expect(flightPrefs).toHaveAttribute("data-open", "false");
        expect(hotelPrefs).toHaveAttribute("data-open", "false");
      });
    });

    it("renders action buttons", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Save Changes" })).toBeInTheDocument();
      });
    });
  });

  describe("form submission", () => {
    it("submits form successfully and navigates to trip details", async () => {
      mockUpdateTrip.mockResolvedValue({ data: { id: "test-trip" } });

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      // Wait for form to load
      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      // Click Save Changes button - waitFor handles async state updates
      const saveButton = screen.getByRole("button", { name: "Save Changes" });
      fireEvent.click(saveButton);

      await waitFor(() => {
        expect(mockUpdateTrip).toHaveBeenCalledWith("test-trip", expect.any(Object));
        expect(mockToastSuccess).toHaveBeenCalledWith("Trip updated successfully!");
        expect(mockRouterPush).toHaveBeenCalledWith("/trips/test-trip");
      });
    });

    it("shows saving state while submitting", async () => {
      // Make the update take longer so we can observe the saving state
      let resolveUpdate: (value: unknown) => void;
      mockUpdateTrip.mockImplementation(
        () => new Promise((resolve) => { resolveUpdate = resolve; })
      );

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      // Wait for form to load
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Save Changes" })).toBeInTheDocument();
      });

      const saveButton = screen.getByRole("button", { name: "Save Changes" });

      // Click submit to trigger async operation
      fireEvent.click(saveButton);

      // Check that button shows saving state
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Saving..." })).toBeInTheDocument();
      });

      // Resolve the update and let promise chain complete
      await act(async () => {
        resolveUpdate?.({ data: {} });
        // Allow microtasks to complete
        await new Promise(resolve => setTimeout(resolve, 0));
      });

      // Wait for submission to complete and state to update
      await waitFor(() => {
        expect(mockRouterPush).toHaveBeenCalled();
      });
    });


    it("handles API 409 conflict error", async () => {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      mockUpdateTrip.mockRejectedValue(new ApiError(409, "Conflict", "Trip name already exists"));

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      const saveButton = screen.getByRole("button", { name: "Save Changes" });
      await act(async () => {
        fireEvent.click(saveButton);
      });

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("A trip with this name already exists.");
      });
      errorSpy.mockRestore();
    });

    it("shows the server's message when multi-city trips are turned off", async () => {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      mockUpdateTrip.mockRejectedValue(
        Object.assign(new ApiError(409, "Conflict", "Multi-city trips are turned off right now."), {
          type: "https://vpt.example/problems/multi-city-disabled",
        })
      );

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });
      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
      });

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Multi-city trips are turned off right now.");
      });
      errorSpy.mockRestore();
    });

    it("a rename of a multi-city trip sends no legs", async () => {
      const base = await mockGetDetails("test-trip");
      const legs = [
        { id: "l0", position: 0, origin: "SFO", destination: "LAX", depart_date: futureDateStr(30), ticket_id: "t" },
        { id: "l1", position: 1, origin: "LAX", destination: "SEA", depart_date: futureDateStr(33), ticket_id: "t" },
        { id: "l2", position: 2, origin: "SEA", destination: "SFO", depart_date: futureDateStr(37), ticket_id: "t" },
      ];
      mockGetDetails.mockResolvedValue({ data: { ...base.data, trip: { ...base.data.trip, legs } } });

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });
      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });
      fireEvent.change(screen.getByTestId("name-input"), { target: { value: "Renamed" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
      });

      await waitFor(() => expect(mockUpdateTrip).toHaveBeenCalled());
      const payload = mockUpdateTrip.mock.calls[0][1];
      expect(payload.name).toBe("Renamed");
      for (const field of ["legs", "origin_airport", "destination_code", "depart_date"]) expect(payload).not.toHaveProperty(field);
    });

    it("renames a trip that has already left, and still refuses moving it earlier", async () => {
      const base = await mockGetDetails("test-trip");
      const [gone, back] = [futureDateStr(-5), futureDateStr(2)];
      const legs = [
        { id: "l0", position: 0, origin: "SFO", destination: "LAX", depart_date: gone, ticket_id: "t" },
        { id: "l1", position: 1, origin: "LAX", destination: "SFO", depart_date: back, ticket_id: "t" },
      ];
      const trip = { ...base.data.trip, origin_airport: "SFO", destination_code: "LAX", is_round_trip: true, depart_date: gone, return_date: back, legs };
      mockGetDetails.mockResolvedValue({ data: { ...base.data, trip } });

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });
      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });
      fireEvent.change(screen.getByTestId("name-input"), { target: { value: "Home soon" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
      });

      await waitFor(() => expect(mockUpdateTrip).toHaveBeenCalled());
      const payload = mockUpdateTrip.mock.calls[0][1];
      expect(payload.name).toBe("Home soon");
      for (const field of ["legs", "depart_date", "return_date"]) expect(payload).not.toHaveProperty(field);
      const before = new Date(`${futureDateStr(-6)}T00:00:00`);
      const saved = new Date(`${gone}T00:00:00`);
      expect(validateDepartDate(before, saved)).toBe("Departure date cannot be in the past");
      expect(validateDepartDate(saved, saved)).toBeUndefined();
    });

    it("handles API 404 error and navigates to trips list", async () => {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      mockUpdateTrip.mockRejectedValue(new ApiError(404, "Not Found", "Trip not found"));

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      const saveButton = screen.getByRole("button", { name: "Save Changes" });
      await act(async () => {
        fireEvent.click(saveButton);
      });

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Trip not found. It may have been deleted.");
        expect(mockRouterPush).toHaveBeenCalledWith("/trips");
      });
      errorSpy.mockRestore();
    });

    it("handles generic API error with detail message", async () => {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      mockUpdateTrip.mockRejectedValue(new ApiError(500, "Server Error", "Database connection failed"));

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      const saveButton = screen.getByRole("button", { name: "Save Changes" });
      await act(async () => {
        fireEvent.click(saveButton);
      });

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Database connection failed");
      });
      errorSpy.mockRestore();
    });

    it("handles non-ApiError errors", async () => {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      mockUpdateTrip.mockRejectedValue(new Error("Network error"));

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      const saveButton = screen.getByRole("button", { name: "Save Changes" });
      await act(async () => {
        fireEvent.click(saveButton);
      });

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith("Failed to update trip. Please try again.");
      });
      errorSpy.mockRestore();
    });

    it("re-enables button after submission error", async () => {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      mockUpdateTrip.mockRejectedValue(new Error("Network error"));

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      const saveButton = screen.getByRole("button", { name: "Save Changes" });
      await act(async () => {
        fireEvent.click(saveButton);
      });

      // After error, button should be re-enabled
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Save Changes" })).not.toBeDisabled();
      });
      errorSpy.mockRestore();
    });
  });



  describe("searchLocations", () => {
    it("calls api.locations.search when searchLocations is invoked", async () => {
      mockSearchLocations.mockResolvedValue([{ code: "LAX", name: "Los Angeles" }]);

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      // Wait for form to load
      await waitFor(() => {
        expect(screen.getByTestId("search-locations-trigger")).toBeInTheDocument();
      });

      // Click search trigger
      const searchButton = screen.getByTestId("search-locations-trigger");
      await act(async () => {
        fireEvent.click(searchButton);
      });

      await waitFor(() => {
        expect(mockSearchLocations).toHaveBeenCalled();
      });
    });
  });

  describe("navigation", () => {
    it("navigates back to trip details when cancel is clicked", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      const cancelButton = screen.getByRole("button", { name: "Cancel" });
      await act(async () => {
        fireEvent.click(cancelButton);
      });

      expect(mockRouterPush).toHaveBeenCalledWith("/trips/test-trip");
    });

    it("links back to trip details from the sign band", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
      });

      expect(screen.getByRole("link", { name: "Trip" })).toHaveAttribute("href", "/trips/test-trip");
      // No unlabelled icon button is left in the page header.
      expect(screen.queryByRole("button", { name: "" })).not.toBeInTheDocument();
    });

    it("navigates to trips list when back button is clicked in error state", async () => {
      await act(async () => {
        render(<TestWrapper tripId="non-existent" />);
      });

      await waitFor(() => {
        expect(screen.getByText("Trip not found")).toBeInTheDocument();
      });

      const backButton = screen.getByText("Back to trips");
      await act(async () => {
        fireEvent.click(backButton);
      });

      expect(mockRouterPush).toHaveBeenCalledWith("/trips");
    });
  });

  describe("section toggles", () => {
    it("renders flight prefs toggle button that can be clicked", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      // Wait for form to load
      await waitFor(() => {
        expect(screen.getByTestId("flight-prefs-section")).toBeInTheDocument();
      });

      // Toggle button should exist and be clickable (tests line 211)
      const toggleButton = screen.getByTestId("flight-prefs-toggle");
      expect(toggleButton).toBeInTheDocument();

      // Click should not throw
      fireEvent.click(toggleButton);
    });

    it("renders hotel prefs toggle button that can be clicked", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      // Wait for form to load
      await waitFor(() => {
        expect(screen.getByTestId("hotel-prefs-section")).toBeInTheDocument();
      });

      // Toggle button should exist and be clickable (tests line 224)
      const toggleButton = screen.getByTestId("hotel-prefs-toggle");
      expect(toggleButton).toBeInTheDocument();

      // Click should not throw
      fireEvent.click(toggleButton);
    });
  });

  describe("validation", () => {
    it("says what is missing instead of saving", async () => {
      await act(async () => {
        render(<TestWrapper tripId="trip-without-prefs" />);
      });

      // Wait for form to load
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Save Changes" })).toBeInTheDocument();
      });

      // Clear the trip name to make the form invalid
      const nameInput = screen.getByDisplayValue("Basic Trip");
      fireEvent.change(nameInput, { target: { value: "" } });

      fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
      expect(screen.getByRole("alert")).toHaveTextContent("trip name");

      // Should NOT call the update API
      expect(mockUpdateTrip).not.toHaveBeenCalled();
    });
  });

  describe("removed from tracking", () => {
    const united = {
      id: "ex-ua",
      kind: "flight",
      offer_key: "f1:x",
      label: "United UA508",
      created_at: "2026-01-20T00:00:00Z",
    };

    it("lists the trip's removed offers", async () => {
      const base = await mockGetDetails("test-trip");
      mockGetDetails.mockResolvedValue({
        data: { ...base.data, trip: { ...base.data.trip, excluded_offers: [united] } },
      });

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByTestId("removed-offers-section")).toHaveAttribute("data-trip-id", "test-trip");
      });
      expect(screen.getByText("United UA508")).toBeInTheDocument();
    });

    it("renders an empty list when the trip has no excluded_offers field", async () => {
      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByTestId("removed-offers-section")).toBeInTheDocument();
      });
      expect(screen.getByTestId("removed-offers-section").querySelectorAll("span")).toHaveLength(0);
    });

    it("reloads the removed list after a restore without resetting unsaved edits", async () => {
      const base = await mockGetDetails("test-trip");
      mockGetDetails.mockResolvedValueOnce({
        data: { ...base.data, trip: { ...base.data.trip, excluded_offers: [united] } },
      });

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });
      await waitFor(() => expect(screen.getByText("United UA508")).toBeInTheDocument());

      fireEvent.change(screen.getByTestId("name-input"), { target: { value: "Edited name" } });
      mockGetDetails.mockResolvedValueOnce({
        data: { ...base.data, trip: { ...base.data.trip, excluded_offers: [] } },
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId("removed-offers-restored"));
      });

      await waitFor(() => expect(screen.queryByText("United UA508")).not.toBeInTheDocument());
      expect(mockGetDetails).toHaveBeenLastCalledWith("test-trip");
      expect(screen.getByTestId("name-input")).toHaveValue("Edited name");
    });

    it("keeps the current list when reloading after a restore fails", async () => {
      const base = await mockGetDetails("test-trip");
      mockGetDetails.mockResolvedValueOnce({
        data: { ...base.data, trip: { ...base.data.trip, excluded_offers: [united] } },
      });

      await act(async () => {
        render(<TestWrapper tripId="test-trip" />);
      });
      await waitFor(() => expect(screen.getByText("United UA508")).toBeInTheDocument());

      mockGetDetails.mockRejectedValueOnce(new Error("network"));
      await act(async () => {
        fireEvent.click(screen.getByTestId("removed-offers-restored"));
      });

      expect(screen.getByText("United UA508")).toBeInTheDocument();
      expect(screen.getByText(/^Update settings for/)).toBeInTheDocument();
    });
  });

  describe("load error handling", () => {
    it("shows not found when API returns empty trip", async () => {
      mockGetDetails.mockResolvedValue({
        data: { trip: null, price_history: [] },
      });

      await act(async () => {
        render(<TestWrapper tripId="empty-trip" />);
      });

      await waitFor(() => {
        expect(screen.getByText("Trip not found")).toBeInTheDocument();
      });
    });

    it("shows ApiError detail when loading fails with ApiError", async () => {
      const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});

      await act(async () => {
        render(<TestWrapper tripId="throw-api-error" />);
      });

      // Should show the error detail from ApiError (tests lines 87-89)
      await waitFor(() => {
        expect(screen.getByText("Database unavailable")).toBeInTheDocument();
      });

      // Should have logged the error
      expect(consoleSpy).toHaveBeenCalledWith(
        "Failed to load trip:",
        expect.any(Error)
      );

      consoleSpy.mockRestore();
    });

    it("shows generic error message when loading fails with non-ApiError", async () => {
      const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});

      await act(async () => {
        render(<TestWrapper tripId="throw-generic-error" />);
      });

      // Should show the generic error message (tests lines 90-91)
      await waitFor(() => {
        expect(screen.getByText("Failed to load trip. Please try again.")).toBeInTheDocument();
      });

      consoleSpy.mockRestore();
    });
  });
});
