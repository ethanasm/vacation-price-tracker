import { act, render, waitFor } from "@testing-library/react";
import type { TripFormData } from "../components/trip-form/types";
import { renderHook } from "@testing-library/react";
import { useTripForm, tripDetailToFormData } from "../lib/hooks/use-trip-form";
import type { TripDetail } from "../lib/api";

type HookRef = {
  current: ReturnType<typeof useTripForm> | null;
};

function HookHarness({
  initialData,
  hookRef,
}: {
  initialData?: Partial<TripFormData>;
  hookRef: HookRef;
}) {
  // Dates start empty, and a payload needs them.
  hookRef.current = useTripForm({ departDate: inDays(1), returnDate: inDays(8), ...initialData });
  return null;
}

function inDays(days: number): Date {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
}

describe("useTripForm", () => {
  it("builds a payload with trimmed codes and one-way dates", () => {
    const hookRef: HookRef = { current: null };
    render(
      <HookHarness
        hookRef={hookRef}
        initialData={{
          originAirport: " sfo ",
          destinationCode: " lax ",
          isRoundTrip: false,
          departDate: new Date(2025, 0, 2),
          returnDate: new Date(2025, 0, 10),
        }}
      />
    );

    act(() => {
      hookRef.current?.setters.setAdults("2");
    });

    const payload = hookRef.current?.getPayload();

    expect(payload?.origin_airport).toBe("SFO");
    expect(payload?.destination_code).toBe("LAX");
    expect(payload?.depart_date).toBe("2025-01-02");
    // One-way trips send return_date as null
    expect(payload?.return_date).toBeNull();
    expect(payload?.adults).toBe(2);
  });

  it("includes flight and hotel prefs when provided", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setAirlines(["UA"]);
      hookRef.current?.setters.setRoomTypes(["Suite"]);
      hookRef.current?.setters.setViews(["Ocean"]);
    });

    const payload = hookRef.current?.getPayload();

    expect(payload?.flight_prefs).not.toBeNull();
    expect(payload?.hotel_prefs).not.toBeNull();
  });

  it("resets state back to defaults", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setName("Winter Trip");
      hookRef.current?.reset();
    });

    expect(hookRef.current?.formData.name).toBe("");
  });

  it("validates required fields and updates errors", async () => {
    const hookRef: HookRef = { current: null };
    render(
      <HookHarness
        hookRef={hookRef}
        initialData={{
          name: "",
          originAirport: "SF",
          destinationCode: "",
          departDate: undefined,
          returnDate: undefined,
          notificationPrefs: {
            thresholdType: "trip_total",
            thresholdValue: "",
            emailEnabled: false,
          },
        }}
      />
    );

    let isValid = true;
    act(() => {
      isValid = hookRef.current?.validate() ?? true;
    });

    await waitFor(() => {
      expect(isValid).toBe(false);
      expect(hookRef.current?.errors.name).toBeDefined();
      expect(hookRef.current?.errors.originAirport).toBeDefined();
      expect(hookRef.current?.errors.destinationCode).toBeDefined();
      expect(hookRef.current?.errors.departDate).toBeDefined();
      // thresholdValue error only shown when email enabled
      expect(hookRef.current?.errors.thresholdValue).toBeUndefined();
    });
  });

  it("falls back when numeric fields are invalid", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setAdults("bad");
      hookRef.current?.setters.setRooms("nope");
      hookRef.current?.setters.setAdultsPerRoom("none");
      hookRef.current?.setters.setRoomTypes(["Suite"]);
      hookRef.current?.setters.setThresholdValue("invalid");
    });

    const payload = hookRef.current?.getPayload();

    expect(payload?.adults).toBe(1);
    expect(payload?.hotel_prefs?.rooms).toBe(1);
    expect(payload?.hotel_prefs?.adults_per_room).toBe(1);
    expect(payload?.notification_prefs.threshold_value).toBe(0);
  });

  it("handles all basic setters correctly", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setName("My Trip");
      hookRef.current?.setters.setOriginAirport("JFK");
      hookRef.current?.setters.setDestinationCode("LAX");
      hookRef.current?.setters.setIsRoundTrip(false);
      hookRef.current?.setters.setDepartDate(new Date(2025, 5, 15));
      hookRef.current?.setters.setReturnDate(new Date(2025, 5, 22));
    });

    expect(hookRef.current?.formData.name).toBe("My Trip");
    expect(hookRef.current?.formData.originAirport).toBe("JFK");
    expect(hookRef.current?.formData.destinationCode).toBe("LAX");
    expect(hookRef.current?.formData.isRoundTrip).toBe(false);
    expect(hookRef.current?.formData.departDate).toEqual(new Date(2025, 5, 15));
    expect(hookRef.current?.formData.returnDate).toEqual(new Date(2025, 5, 22));
  });

  it("handles flight preference setters", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setCabin("business");
      hookRef.current?.setters.setStopsMode("nonstop");
      hookRef.current?.setters.setAirlines(["UA", "AA"]);
    });

    expect(hookRef.current?.formData.flightPrefs.cabin).toBe("business");
    expect(hookRef.current?.formData.flightPrefs.stopsMode).toBe("nonstop");
    expect(hookRef.current?.formData.flightPrefs.airlines).toEqual(["UA", "AA"]);
  });

  it("handles hotel preference setters", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setRooms("2");
      hookRef.current?.setters.setAdultsPerRoom("3");
      hookRef.current?.setters.setRoomSelectionMode("best_value");
      hookRef.current?.setters.setRoomTypes(["King", "Queen"]);
      hookRef.current?.setters.setViews(["Ocean", "Garden"]);
    });

    expect(hookRef.current?.formData.hotelPrefs.rooms).toBe("2");
    expect(hookRef.current?.formData.hotelPrefs.adultsPerRoom).toBe("3");
    expect(hookRef.current?.formData.hotelPrefs.roomSelectionMode).toBe("best_value");
    expect(hookRef.current?.formData.hotelPrefs.roomTypes).toEqual(["King", "Queen"]);
    expect(hookRef.current?.formData.hotelPrefs.views).toEqual(["Ocean", "Garden"]);
  });

  it("handles notification preference setters", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setThresholdType("flight_only");
      hookRef.current?.setters.setThresholdValue("500");
      hookRef.current?.setters.setEmailEnabled(false);
    });

    expect(hookRef.current?.formData.notificationPrefs.thresholdType).toBe("flight_only");
    expect(hookRef.current?.formData.notificationPrefs.thresholdValue).toBe("500");
    expect(hookRef.current?.formData.notificationPrefs.emailEnabled).toBe(false);
  });

  it("handles section toggle setters", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setFlightPrefsOpen(true);
      hookRef.current?.setters.setHotelPrefsOpen(true);
    });

    expect(hookRef.current?.formData.flightPrefsOpen).toBe(true);
    expect(hookRef.current?.formData.hotelPrefsOpen).toBe(true);
  });

  it("includes flight prefs when section is open", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setFlightPrefsOpen(true);
    });

    const payload = hookRef.current?.getPayload();

    expect(payload?.flight_prefs).not.toBeNull();
  });

  it("includes hotel prefs when section is open", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setHotelPrefsOpen(true);
    });

    const payload = hookRef.current?.getPayload();

    expect(payload?.hotel_prefs).not.toBeNull();
  });

  it("omits flight prefs when trackFlights is false", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} initialData={{ trackFlights: false }} />);

    const payload = hookRef.current?.getPayload();

    expect(payload?.flight_prefs).toBeNull();
  });

  it("omits hotel prefs when trackHotels is false", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} initialData={{ trackHotels: false }} />);

    const payload = hookRef.current?.getPayload();

    expect(payload?.hotel_prefs).toBeNull();
  });

  it("includes return date for round trips", () => {
    const hookRef: HookRef = { current: null };
    render(
      <HookHarness
        hookRef={hookRef}
        initialData={{
          isRoundTrip: true,
          departDate: new Date(2025, 0, 2),
          returnDate: new Date(2025, 0, 10),
        }}
      />
    );

    const payload = hookRef.current?.getPayload();

    expect(payload?.return_date).toBe("2025-01-10");
  });

  it("handles valid threshold value", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setEmailEnabled(true);
      hookRef.current?.setters.setThresholdValue("250.50");
    });

    const payload = hookRef.current?.getPayload();

    expect(payload?.notification_prefs.threshold_value).toBe(250.5);
  });

  it("returns valid when form is correct", () => {
    const hookRef: HookRef = { current: null };
    // Use future dates relative to today
    const today = new Date();
    const departDate = new Date(today);
    departDate.setDate(today.getDate() + 30);
    const returnDate = new Date(today);
    returnDate.setDate(today.getDate() + 37);

    render(
      <HookHarness
        hookRef={hookRef}
        initialData={{
          name: "Valid Trip",
          originAirport: "SFO",
          destinationCode: "LAX",
          departDate,
          returnDate,
          hotelPrefs: {
            rooms: "1",
            adultsPerRoom: "2",
            city: "Los Angeles",
            roomSelectionMode: "cheapest",
            roomTypes: [],
            views: [],
            minStarRating: "any",
          },
          notificationPrefs: {
            thresholdType: "trip_total",
            thresholdValue: "100",
            emailEnabled: false,
          },
        }}
      />
    );

    let isValid = false;
    act(() => {
      isValid = hookRef.current?.validate() ?? false;
    });

    expect(isValid).toBe(true);
    expect(hookRef.current?.errors).toEqual({});
  });

  it("throws error when depart date is undefined in payload", () => {
    const hookRef: HookRef = { current: null };
    render(
      <HookHarness
        hookRef={hookRef}
        initialData={{
          departDate: undefined,
        }}
      />
    );

    // getPayload throws when depart_date is undefined (validation should prevent this)
    expect(() => hookRef.current?.getPayload()).toThrow(
      "Date is required but was not provided"
    );
  });

  it("defaults trackFlights and trackHotels to true with empty city", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);
    expect(hookRef.current?.formData.trackFlights).toBe(true);
    expect(hookRef.current?.formData.trackHotels).toBe(true);
    expect(hookRef.current?.formData.hotelPrefs.city).toBe("");
  });

  it("emits track flags and hotel city in the payload", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setName("Miami Beach");
      hookRef.current?.setters.setOriginAirport("SFO");
      hookRef.current?.setters.setDestinationCode("MIA");
      hookRef.current?.setters.setCity("South Beach");
      hookRef.current?.setters.setTrackFlights(false);
      hookRef.current?.setters.setTrackHotels(true);
    });

    const payload = hookRef.current?.getPayload();
    expect(payload?.track_flights).toBe(false);
    expect(payload?.track_hotels).toBe(true);
    expect(payload?.flight_prefs).toBeNull();
    expect(payload?.hotel_prefs?.city).toBe("South Beach");
  });

  it("omits hotel_prefs when trackHotels is false", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setTrackFlights(true);
      hookRef.current?.setters.setTrackHotels(false);
    });

    const payload = hookRef.current?.getPayload();
    expect(payload?.track_flights).toBe(true);
    expect(payload?.track_hotels).toBe(false);
    expect(payload?.hotel_prefs).toBeNull();
  });

  it("isValid is false when both tracking flags are off", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} />);

    act(() => {
      hookRef.current?.setters.setName("Trip");
      hookRef.current?.setters.setOriginAirport("SFO");
      hookRef.current?.setters.setDestinationCode("MIA");
      hookRef.current?.setters.setTrackFlights(false);
      hookRef.current?.setters.setTrackHotels(false);
    });

    expect(hookRef.current?.isValid).toBe(false);
  });
});

describe("tripDetailToFormData", () => {
  const baseTripDetail: TripDetail = {
    id: "test-trip-1",
    name: "Hawaii Vacation",
    origin_airport: "SFO",
    destination_code: "HNL",
    depart_date: "2025-06-15",
    return_date: "2025-06-22",
    is_round_trip: true,
    adults: 2,
    track_flights: true,
    track_hotels: true,
    status: "active",
    current_flight_price: "500.00",
    current_hotel_price: "700.00",
    total_price: "1200.00",
    last_refreshed: "2025-01-21T10:30:00Z",
    flight_prefs: null,
    hotel_prefs: null,
    notification_prefs: null,
    created_at: "2025-01-15T10:00:00Z",
    updated_at: "2025-01-20T15:30:00Z",
  };

  it("converts basic trip details correctly", () => {
    const formData = tripDetailToFormData(baseTripDetail);

    expect(formData.name).toBe("Hawaii Vacation");
    expect(formData.originAirport).toBe("SFO");
    expect(formData.destinationCode).toBe("HNL");
    expect(formData.isRoundTrip).toBe(true);
    expect(formData.adults).toBe("2");
  });

  it("parses dates correctly", () => {
    const formData = tripDetailToFormData(baseTripDetail);

    // parseISO parses dates as local time, so check year/month/day
    expect(formData.departDate?.getFullYear()).toBe(2025);
    expect(formData.departDate?.getMonth()).toBe(5); // June (0-indexed)
    expect(formData.departDate?.getDate()).toBe(15);
    expect(formData.returnDate?.getFullYear()).toBe(2025);
    expect(formData.returnDate?.getMonth()).toBe(5);
    expect(formData.returnDate?.getDate()).toBe(22);
  });

  it("starts a trip without hotel settings at rooms for everyone", () => {
    const { hotelPrefs } = tripDetailToFormData({ ...baseTripDetail, adults: 4, hotel_prefs: null });
    expect([hotelPrefs.rooms, hotelPrefs.adultsPerRoom]).toEqual(["1", "4"]);
  });

  it("handles null dates", () => {
    const tripWithNullDates: TripDetail = {
      ...baseTripDetail,
      depart_date: "",
      return_date: "",
    };

    const formData = tripDetailToFormData(tripWithNullDates);

    expect(formData.departDate).toBeUndefined();
    expect(formData.returnDate).toBeUndefined();
  });

  it("converts flight preferences correctly", () => {
    const tripWithFlightPrefs: TripDetail = {
      ...baseTripDetail,
      flight_prefs: {
        cabin: "business",
        stops_mode: "nonstop",
        max_stops: null,
        airlines: ["UA", "DL"],
        include_basic_fares: true,
        include_agency_fares: false,
      },
    };

    const formData = tripDetailToFormData(tripWithFlightPrefs);

    expect(formData.flightPrefs.cabin).toBe("business");
    expect(formData.flightPrefs.stopsMode).toBe("nonstop");
    expect(formData.flightPrefs.includeBasicFares).toBe(true);
    expect(formData.flightPrefs.includeAgencyFares).toBe(false);
    expect(formData.flightPrefs.airlines).toEqual(["UA", "DL"]);
    expect(formData.flightPrefsOpen).toBe(true);
  });

  it("converts hotel preferences correctly", () => {
    const tripWithHotelPrefs: TripDetail = {
      ...baseTripDetail,
      hotel_prefs: {
        rooms: 2,
        adults_per_room: 2,
        room_selection_mode: "preferred",
        preferred_room_types: ["King", "Suite"],
        preferred_views: ["Ocean"],
      },
    };

    const formData = tripDetailToFormData(tripWithHotelPrefs);

    expect(formData.hotelPrefs.rooms).toBe("2");
    expect(formData.hotelPrefs.adultsPerRoom).toBe("2");
    expect(formData.hotelPrefs.roomSelectionMode).toBe("preferred");
    expect(formData.hotelPrefs.roomTypes).toEqual(["King", "Suite"]);
    expect(formData.hotelPrefs.views).toEqual(["Ocean"]);
    expect(formData.hotelPrefsOpen).toBe(true);
  });

  it("converts notification preferences correctly", () => {
    const tripWithNotifPrefs: TripDetail = {
      ...baseTripDetail,
      notification_prefs: {
        threshold_type: "flight_total",
        threshold_value: "1000",
        notify_without_threshold: false,
        email_enabled: true,
      },
    };

    const formData = tripDetailToFormData(tripWithNotifPrefs);

    expect(formData.notificationPrefs.thresholdType).toBe("flight_total");
    expect(formData.notificationPrefs.thresholdValue).toBe("1000");
    expect(formData.notificationPrefs.emailEnabled).toBe(true);
  });

  it("uses default values when preferences are null", () => {
    const formData = tripDetailToFormData(baseTripDetail);

    // Flight prefs defaults
    expect(formData.flightPrefs.cabin).toBe("economy");
    expect(formData.flightPrefs.stopsMode).toBe("any");
    expect(formData.flightPrefs.airlines).toEqual([]);
    expect(formData.flightPrefsOpen).toBe(false);

    // Hotel prefs defaults
    expect(formData.hotelPrefs.rooms).toBe("1");
    expect(formData.hotelPrefs.adultsPerRoom).toBe("2");
    expect(formData.hotelPrefs.roomSelectionMode).toBe("cheapest");
    expect(formData.hotelPrefs.roomTypes).toEqual([]);
    expect(formData.hotelPrefs.views).toEqual([]);
    expect(formData.hotelPrefsOpen).toBe(false);

    // Notification prefs defaults
    expect(formData.notificationPrefs.thresholdType).toBe("trip_total");
    expect(formData.notificationPrefs.thresholdValue).toBe("");
    expect(formData.notificationPrefs.emailEnabled).toBe(true);
  });

  it("shows an any-drop alert as a blank price, so the trip can be saved", () => {
    for (const notify of [true, false]) {
      const formData = tripDetailToFormData({
        ...baseTripDetail,
        notification_prefs: {
          threshold_type: "trip_total",
          threshold_value: "0.00",
          notify_without_threshold: notify,
          email_enabled: true,
        },
      });
      expect(formData.notificationPrefs.thresholdValue).toBe("");
      expect(formData.notificationPrefs.emailEnabled).toBe(true);
    }
  });

  it("handles one-way trips", () => {
    const oneWayTrip: TripDetail = {
      ...baseTripDetail,
      is_round_trip: false,
      return_date: "",
    };

    const formData = tripDetailToFormData(oneWayTrip);

    expect(formData.isRoundTrip).toBe(false);
    expect(formData.returnDate).toBeUndefined();
  });

  it("turns a bought side's switch off and marks it bought", () => {
    const formData = tripDetailToFormData({
      ...baseTripDetail,
      track_flights: true, // a stale flag: the purchase wins
      purchases: [
        {
          id: "pf",
          kind: "flight",
          price: "512.00",
          purchased_on: "2025-06-01",
          label: "UA1",
          created_at: "2025-06-01T00:00:00Z",
        },
      ],
    });
    expect(formData.trackFlights).toBe(false);
    expect(formData.boughtFlights).toBe(true);
    expect(formData.trackHotels).toBe(true);
    expect(formData.boughtHotels).toBe(false);
  });
});

describe("useTripForm purchases", () => {
  it("syncs the switches with purchases: a mark turns a side off, an undo back on", () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} initialData={{ trackFlights: true, trackHotels: true }} />);

    act(() => hookRef.current?.setters.syncPurchases({ flight: true, hotel: false }));
    expect(hookRef.current?.formData.trackFlights).toBe(false);
    expect(hookRef.current?.formData.boughtFlights).toBe(true);
    expect(hookRef.current?.getPayload().track_flights).toBe(false);

    act(() => hookRef.current?.setters.syncPurchases({ flight: false, hotel: false }));
    expect(hookRef.current?.formData.trackFlights).toBe(true);
    expect(hookRef.current?.formData.boughtFlights).toBe(false);
    expect(hookRef.current?.getPayload().track_flights).toBe(true);
  });

  it("is valid with both sides bought and neither tracked", async () => {
    const hookRef: HookRef = { current: null };
    render(<HookHarness hookRef={hookRef} initialData={{ name: "Lisbon", originAirport: "SFO", destinationCode: "LIS" }} />);
    act(() => hookRef.current?.setters.syncPurchases({ flight: true, hotel: true }));
    await waitFor(() => expect(hookRef.current?.isValid).toBe(true));
  });
});

describe("useTripForm multi-city", () => {
  const day = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    d.setHours(0, 0, 0, 0);
    return d;
  };
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  function renderMultiCity(initialData: Partial<TripFormData> = {}) {
    const hookRef: HookRef = { current: null };
    render(
      <HookHarness
        hookRef={hookRef}
        initialData={{
          name: "Japan",
          originAirport: "SFO",
          destinationCode: "NRT",
          departDate: day(10),
          returnDate: day(20),
          ...initialData,
        }}
      />
    );
    act(() => hookRef.current?.setters.setTripType("multi_city"));
    return hookRef;
  }

  it("starts with two rows seeded from the route: the second leaves from the first's arrival", () => {
    const hookRef = renderMultiCity();
    const form = hookRef.current?.formData;
    expect(form?.tripType).toBe("multi_city");
    expect(form?.isRoundTrip).toBe(false);
    expect(form?.legs).toEqual([
      { origin: "SFO", destination: "NRT", date: day(10) },
      { origin: "NRT", destination: "", date: day(10) },
    ]);
  });

  it("adds a flight from the row above, up to six, and removes any but the first down to two", () => {
    const hookRef = renderMultiCity();
    act(() => hookRef.current?.setters.setLeg(1, { origin: "NRT", destination: "KIX", date: day(14) }));
    act(() => hookRef.current?.setters.addLeg());
    expect(hookRef.current?.formData.legs[2]).toEqual({ origin: "KIX", destination: "", date: day(14) });

    for (let i = 0; i < 5; i++) act(() => hookRef.current?.setters.addLeg());
    expect(hookRef.current?.formData.legs).toHaveLength(6);

    act(() => hookRef.current?.setters.removeLeg(0));
    expect(hookRef.current?.formData.legs).toHaveLength(6);
    for (let i = 0; i < 5; i++) act(() => hookRef.current?.setters.removeLeg(1));
    expect(hookRef.current?.formData.legs).toHaveLength(2);
  });

  it("sends the flights in order, the route fields from them, and the hotel stay", () => {
    const hookRef = renderMultiCity();
    act(() => {
      hookRef.current?.setters.setLeg(1, { origin: "NRT", destination: "KIX", date: day(14) });
      hookRef.current?.setters.addLeg();
    });
    act(() => hookRef.current?.setters.setLeg(2, { origin: "KIX", destination: "SFO", date: day(18) }));
    act(() => hookRef.current?.setters.setCity("Tokyo"));

    const payload = hookRef.current?.getPayload();
    expect(payload?.legs).toEqual([
      { origin: "SFO", destination: "NRT", depart_date: iso(day(10)) },
      { origin: "NRT", destination: "KIX", depart_date: iso(day(14)) },
      { origin: "KIX", destination: "SFO", depart_date: iso(day(18)) },
    ]);
    expect(payload?.origin_airport).toBe("SFO");
    expect(payload?.destination_code).toBe("NRT");
    expect(payload?.depart_date).toBe(iso(day(10)));
    expect(payload?.return_date).toBe(iso(day(18)));
    expect(payload?.is_round_trip).toBe(true);
    expect(payload?.hotel_prefs?.check_in).toBe(iso(day(10)));
    expect(payload?.hotel_prefs?.check_out).toBe(iso(day(18)));

    act(() => {
      hookRef.current?.setters.setCheckIn(day(11));
      hookRef.current?.setters.setCheckOut(day(17));
    });
    expect(hookRef.current?.getPayload().hotel_prefs?.check_in).toBe(iso(day(11)));
    expect(hookRef.current?.getPayload().hotel_prefs?.check_out).toBe(iso(day(17)));
  });

  it("checks out the day after when every flight is on one day", () => {
    const hookRef = renderMultiCity();
    act(() => hookRef.current?.setters.setLeg(1, { origin: "NRT", destination: "KIX", date: day(10) }));
    act(() => hookRef.current?.setters.setCity("Tokyo"));
    const payload = hookRef.current?.getPayload();
    expect(payload?.hotel_prefs?.check_in).toBe(iso(day(10)));
    expect(payload?.hotel_prefs?.check_out).toBe(iso(day(11)));
    expect(payload?.is_round_trip).toBe(false);
  });

  it("the next row leaves from where this one lands, until its From is edited", () => {
    const hookRef = renderMultiCity({ destinationCode: "" });
    act(() => hookRef.current?.setters.setLeg(0, { origin: "SFO", destination: "MUC", date: day(10) }));
    expect(hookRef.current?.formData.legs[1].origin).toBe("MUC");
    act(() => hookRef.current?.setters.setLeg(0, { origin: "SFO", destination: "BER", date: day(10) }));
    expect(hookRef.current?.formData.legs[1].origin).toBe("BER");

    act(() => hookRef.current?.setters.setLeg(1, { origin: "MUC", destination: "SFO", date: day(14) }));
    act(() => hookRef.current?.setters.setLeg(0, { origin: "SFO", destination: "FRA", date: day(10) }));
    expect(hookRef.current?.formData.legs[1].origin).toBe("MUC");
  });

  it("a row's error waits until focus leaves the row", async () => {
    const hookRef = renderMultiCity({ destinationCode: "" });
    act(() => hookRef.current?.setters.setLeg(0, { origin: "SFO", destination: "", date: day(10) }));
    expect(hookRef.current?.errors.legs).toBeUndefined();
    act(() => hookRef.current?.setters.blurLeg(0));
    await waitFor(() => expect(hookRef.current?.errors.legs?.[0]).toBe("Choose an airport"));
    expect(hookRef.current?.errors.legs?.[1]).toBeUndefined();
  });

  it("moving a flight past the next one says so on the next row", async () => {
    const hookRef = renderMultiCity();
    act(() => hookRef.current?.setters.setLeg(1, { origin: "NRT", destination: "SFO", date: day(14) }));
    act(() => hookRef.current?.setters.setLeg(0, { origin: "SFO", destination: "NRT", date: day(16) }));
    act(() => hookRef.current?.setters.blurLeg(0));
    await waitFor(() => expect(hookRef.current?.errors.legs?.[1]).toBe("This flight is before the one above it"));
  });

  it("leaving a row doesn't reveal the next row's other errors", async () => {
    const hookRef = renderMultiCity({ destinationCode: "" });
    act(() => hookRef.current?.setters.setLeg(0, { origin: "SFO", destination: "", date: day(10) }));
    act(() => hookRef.current?.setters.blurLeg(0));
    await waitFor(() => expect(hookRef.current?.errors.legs?.[0]).toBeDefined());
    expect(hookRef.current?.errors.legs?.[1]).toBeUndefined();
  });

  it("shows a row's error once focus has left that row", async () => {
    const hookRef = renderMultiCity();
    act(() => hookRef.current?.setters.setLeg(0, { origin: "SFO", destination: "SFO", date: day(10) }));
    act(() => hookRef.current?.setters.blurLeg(0));
    await waitFor(() => expect(hookRef.current?.errors.legs?.[0]).toBe("Pick two different airports"));
    // The untouched second row (no To yet) stays quiet until submit.
    expect(hookRef.current?.errors.legs?.[1]).toBeUndefined();
    expect(hookRef.current?.isValid).toBe(false);
    act(() => {
      hookRef.current?.validate();
    });
    await waitFor(() => expect(hookRef.current?.errors.legs?.[1]).toBe("Choose an airport"));
  });

  it("round trip and one-way send no legs on create and clear the hotel stay", () => {
    const hookRef = renderMultiCity();
    act(() => hookRef.current?.setters.setCity("Tokyo"));
    act(() => hookRef.current?.setters.setTripType("round_trip"));
    const payload = hookRef.current?.getPayload();
    expect(payload?.legs).toBeUndefined();
    expect(payload?.is_round_trip).toBe(true);
    expect(payload?.hotel_prefs?.check_in).toBeNull();
    expect(payload?.hotel_prefs?.check_out).toBeNull();
  });

  it("switching back to round trip takes the route from the flights", () => {
    const hookRef = renderMultiCity();
    act(() => {
      hookRef.current?.setters.setLeg(0, { origin: "OAK", destination: "HND", date: day(12) });
      hookRef.current?.setters.setLeg(1, { origin: "HND", destination: "OAK", date: day(19) });
    });
    act(() => hookRef.current?.setters.setTripType("round_trip"));
    const form = hookRef.current?.formData;
    expect(form?.isRoundTrip).toBe(true);
    expect(form?.originAirport).toBe("OAK");
    expect(form?.destinationCode).toBe("HND");
    expect(form?.departDate).toEqual(day(12));
    expect(form?.returnDate).toEqual(day(19));
  });

  it("when editing, sends legs for every trip type only when the flights changed", () => {
    const hookRef: HookRef = { current: null };
    render(
      <HookHarness
        hookRef={hookRef}
        initialData={{ originAirport: "SFO", destinationCode: "NRT", departDate: day(10), returnDate: day(20) }}
      />
    );
    const original = [
      { origin: "SFO", destination: "NRT", depart_date: iso(day(10)) },
      { origin: "NRT", destination: "SFO", depart_date: iso(day(20)) },
    ];
    expect(hookRef.current?.getPayload({ originalLegs: original }).legs).toBeUndefined();

    act(() => hookRef.current?.setters.setReturnDate(day(21)));
    expect(hookRef.current?.getPayload({ originalLegs: original }).legs).toEqual([
      { origin: "SFO", destination: "NRT", depart_date: iso(day(10)) },
      { origin: "NRT", destination: "SFO", depart_date: iso(day(21)) },
    ]);

    act(() => hookRef.current?.setters.setTripType("one_way"));
    expect(hookRef.current?.getPayload({ originalLegs: original }).legs).toEqual([
      { origin: "SFO", destination: "NRT", depart_date: iso(day(10)) },
    ]);
  });
});

describe("tripDetailToFormData legs", () => {
  const trip = (legs: { origin: string; destination: string; depart_date: string }[], extra: Partial<TripDetail> = {}) =>
    ({
      id: "t1",
      name: "Japan",
      origin_airport: legs[0]?.origin ?? "SFO",
      destination_code: legs[0]?.destination ?? "NRT",
      depart_date: legs[0]?.depart_date ?? "2027-05-04",
      return_date: legs.length > 1 ? legs[legs.length - 1].depart_date : null,
      is_round_trip: legs.length > 1 && legs[legs.length - 1].destination === legs[0].origin,
      adults: 1,
      track_flights: true,
      track_hotels: true,
      status: "active",
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
      flights_paused: false,
      legs: legs.map((leg, position) => ({ id: `leg-${position}`, position, ticket_id: "t-0", ...leg })),
      ...extra,
    }) as TripDetail;

  it("opens a trip whose flights are not a plain round trip as Multi-city", () => {
    const form = tripDetailToFormData(
      trip([
        { origin: "SFO", destination: "NRT", depart_date: "2027-05-04" },
        { origin: "NRT", destination: "KIX", depart_date: "2027-05-10" },
        { origin: "KIX", destination: "SFO", depart_date: "2027-05-18" },
      ])
    );
    expect(form.tripType).toBe("multi_city");
    expect(form.isRoundTrip).toBe(false);
    expect(form.legs.map((l) => `${l.origin}${l.destination}`)).toEqual(["SFONRT", "NRTKIX", "KIXSFO"]);
    expect(form.legs[2].date?.getDate()).toBe(18);
  });

  it("an open jaw of two flights is Multi-city too", () => {
    const form = tripDetailToFormData(
      trip([
        { origin: "SFO", destination: "NRT", depart_date: "2027-05-04" },
        { origin: "KIX", destination: "SFO", depart_date: "2027-05-18" },
      ])
    );
    expect(form.tripType).toBe("multi_city");
  });

  it("a reversed pair is a round trip and a single flight is one-way", () => {
    expect(
      tripDetailToFormData(
        trip([
          { origin: "SFO", destination: "NRT", depart_date: "2027-05-04" },
          { origin: "NRT", destination: "SFO", depart_date: "2027-05-18" },
        ])
      ).tripType
    ).toBe("round_trip");
    expect(tripDetailToFormData(trip([{ origin: "SFO", destination: "NRT", depart_date: "2027-05-04" }])).tripType).toBe(
      "one_way"
    );
  });

  it("keeps hotel dates only when they differ from the flights", () => {
    const legs = [
      { origin: "SFO", destination: "NRT", depart_date: "2027-05-04" },
      { origin: "NRT", destination: "KIX", depart_date: "2027-05-10" },
      { origin: "KIX", destination: "SFO", depart_date: "2027-05-18" },
    ];
    const hotel = (check_in: string, check_out: string) =>
      tripDetailToFormData(
        trip(legs, {
          hotel_prefs: {
            rooms: 1,
            adults_per_room: 2,
            city: "Tokyo",
            room_selection_mode: "cheapest",
            check_in,
            check_out,
          },
        })
      ).hotelPrefs;
    expect(hotel("2027-05-04", "2027-05-18").checkIn).toBeUndefined();
    expect(hotel("2027-05-04", "2027-05-18").checkOut).toBeUndefined();
    expect(hotel("2027-05-05", "2027-05-10").checkIn?.getDate()).toBe(5);
    expect(hotel("2027-05-05", "2027-05-10").checkOut?.getDate()).toBe(10);
  });
});

describe("useTripForm alerts", () => {
  const prefs = (act_: (setters: ReturnType<typeof useTripForm>["setters"]) => void) => {
    const { result } = renderHook(() => useTripForm({ departDate: inDays(1), returnDate: inDays(8) }));
    act(() => act_(result.current.setters));
    return result.current.getPayload().notification_prefs;
  };

  it("a new trip alerts on any drop", () => {
    expect(prefs(() => {})).toEqual({
      threshold_type: "trip_total",
      threshold_value: 0,
      notify_without_threshold: true,
      email_enabled: true,
    });
  });

  it("a typed price is saved, also while the alert is off", () => {
    expect(prefs((s) => s.setThresholdValue("3000"))).toMatchObject({
      threshold_value: 3000,
      notify_without_threshold: false,
      email_enabled: true,
    });
    expect(
      prefs((s) => {
        s.setThresholdValue("3000");
        s.setEmailEnabled(false);
      })
    ).toMatchObject({ threshold_value: 3000, notify_without_threshold: false, email_enabled: false });
    expect(prefs((s) => s.setThresholdValue("185,25"))).toMatchObject({ threshold_value: 185.25 });
  });

  it("keeps the saved price when the alert is off and the field holds no price", () => {
    const { result } = renderHook(() => useTripForm());
    act(() => result.current.seedForm({
      ...result.current.formData,
      departDate: new Date(2027, 5, 1),
      returnDate: new Date(2027, 5, 8),
      notificationPrefs: { thresholdType: "trip_total", thresholdValue: "1500", emailEnabled: false },
    }));
    const saved = (typed: string) => {
      act(() => result.current.setters.setThresholdValue(typed));
      return result.current.getPayload().notification_prefs.threshold_value;
    };
    expect(saved("12.")).toBe(1500);
    expect(saved("")).toBe(0);
  });

  it("shows a price error only once the field is left", () => {
    const { result } = renderHook(() => useTripForm());
    act(() => result.current.setters.setThresholdValue("185."));
    expect(result.current.errors.thresholdValue).toBeUndefined();
    act(() => result.current.setters.blurThresholdValue());
    expect(result.current.errors.thresholdValue).toBe("Enter a price above $0, or leave it blank");
    act(() => result.current.setters.setThresholdValue("185.25"));
    expect(result.current.errors.thresholdValue).toBeUndefined();
  });
});

describe("useTripForm rooms", () => {
  const rooms = (result: { current: ReturnType<typeof useTripForm> }) => {
    const { hotelPrefs } = result.current.formData;
    return `${hotelPrefs.rooms}x${hotelPrefs.adultsPerRoom}`;
  };

  it("follow the number of travelers", () => {
    const { result } = renderHook(() => useTripForm());
    expect(rooms(result)).toBe("1x1");
    act(() => result.current.setters.setAdults("4"));
    expect(rooms(result)).toBe("1x4");
    act(() => result.current.setters.setAdults("5"));
    expect(rooms(result)).toBe("2x3");
  });

  it("stay as chosen once the traveler changes them", () => {
    const { result } = renderHook(() => useTripForm());
    act(() => result.current.setters.setAdults("4"));
    act(() => {
      result.current.setters.setRooms("2");
      result.current.setters.setAdultsPerRoom("2");
    });
    act(() => result.current.setters.setAdults("6"));
    expect(rooms(result)).toBe("2x2");
  });
});

describe("useTripForm filling in the name and hotel city", () => {
  const create = (initial?: Partial<TripFormData>) =>
    renderHook(() => useTripForm(initial, { fillFromDestination: true })).result;

  it("names the trip and its hotel city after the destination, and keeps up with changes", () => {
    const result = create();
    act(() => result.current.setters.setDestinationCode("OGG"));
    expect(result.current.formData.name).toBe("Kahului");
    expect(result.current.formData.hotelPrefs.city).toBe("Kahului");

    act(() => {
      result.current.setters.setDepartDate(new Date(2027, 7, 20));
      result.current.setters.setReturnDate(new Date(2027, 7, 27));
    });
    expect(result.current.formData.name).toBe("Kahului · Aug 20–27");

    act(() => result.current.setters.setDestinationCode("MUC"));
    expect(result.current.formData.name).toBe("Munich · Aug 20–27");
    expect(result.current.formData.hotelPrefs.city).toBe("Munich");
  });

  it("never replaces what the traveler typed, even an emptied field", () => {
    const result = create();
    act(() => result.current.setters.setName("Honeymoon"));
    act(() => result.current.setters.setDestinationCode("OGG"));
    expect(result.current.formData.name).toBe("Honeymoon");

    act(() => result.current.setters.setCity(""));
    act(() => result.current.setters.setDestinationCode("MUC"));
    expect(result.current.formData.hotelPrefs.city).toBe("");
  });

  it("uses the first flight of a multi-city trip, through the last flight's date", () => {
    const result = create({ originAirport: "SFO", destinationCode: "MUC", departDate: new Date(2027, 7, 25) });
    act(() => result.current.setters.setTripType("multi_city"));
    act(() => result.current.setters.setLeg(1, { origin: "VIE", destination: "BOS", date: new Date(2027, 8, 9) }));
    expect(result.current.formData.name).toBe("Munich · Aug 25 – Sep 9");
  });

  it("leaves an existing trip alone", () => {
    const { result } = renderHook(() => useTripForm());
    act(() => result.current.setters.setDestinationCode("OGG"));
    expect(result.current.formData.name).toBe("");
  });

  it("updates an auto-generated title on edit when dates or trip type change, without touching custom titles", () => {
    const { result } = renderHook(() => useTripForm(undefined, { autoUpdateName: true }));
    const autoTrip = tripDetailToFormData({
      id: "t-auto",
      name: "San Diego · May 10–14",
      origin_airport: "SFO",
      destination_code: "SAN",
      depart_date: "2027-05-10",
      return_date: "2027-05-14",
      is_round_trip: true,
      adults: 2,
      track_flights: true,
      track_hotels: true,
      status: "active",
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
      flights_paused: false,
      hotel_prefs: {
        rooms: 1,
        adults_per_room: 2,
        city: "La Jolla",
        room_selection_mode: "cheapest",
        preferred_room_types: [],
        preferred_views: [],
        min_star_rating: null,
      },
    } as TripDetail);

    act(() => result.current.seedForm(autoTrip));
    expect(result.current.formData.name).toBe("San Diego · May 10–14");
    expect(result.current.formData.hotelPrefs.city).toBe("La Jolla");

    // Extending the return date updates the auto-generated title and preserves saved hotel city.
    act(() => result.current.setters.setReturnDate(new Date(2027, 4, 15)));
    expect(result.current.formData.name).toBe("San Diego · May 10–15");
    expect(result.current.formData.hotelPrefs.city).toBe("La Jolla");

    // Switching to one-way drops the return date from the title.
    act(() => result.current.setters.setTripType("one_way"));
    expect(result.current.formData.name).toBe("San Diego · May 10");

    // Typing a custom name stops further automatic title updates.
    act(() => result.current.setters.setName("Beach Week"));
    act(() => result.current.setters.setDepartDate(new Date(2027, 4, 12)));
    expect(result.current.formData.name).toBe("Beach Week");

    // Seeding a trip that already has a custom name never overwrites it on date edit.
    act(() => result.current.seedForm({ ...autoTrip, name: "Family Reunion" }));
    act(() => result.current.setters.setReturnDate(new Date(2027, 4, 18)));
    expect(result.current.formData.name).toBe("Family Reunion");
  });
});

describe("one-way hotel tracking defaults", () => {
  it("defaults Track Hotel Prices to unchecked when switching to One-way and restores it when switching back", () => {
    const { result } = renderHook(() => useTripForm(undefined, { fillFromDestination: true }));
    expect(result.current.formData.trackHotels).toBe(true);

    act(() => result.current.setters.setHotelPrefsOpen(true));
    act(() => result.current.setters.setTripType("one_way"));
    expect(result.current.formData.trackHotels).toBe(false);
    expect(result.current.formData.hotelPrefsOpen).toBe(false);

    act(() => result.current.setters.setTripType("round_trip"));
    expect(result.current.formData.trackHotels).toBe(true);
  });

  it("initializes one-way forms with Track Hotel Prices unchecked and restores it when switched to round trip", () => {
    const { result } = renderHook(() =>
      useTripForm({ tripType: "one_way", isRoundTrip: false }, { fillFromDestination: true })
    );
    expect(result.current.formData.trackHotels).toBe(false);

    act(() => result.current.setters.setTripType("round_trip"));
    expect(result.current.formData.trackHotels).toBe(true);
  });

  it("respects an explicit hotel tracking choice on One-way and sends explicit check-in/out dates", () => {
    const { result } = renderHook(() =>
      useTripForm(
        {
          name: "San Diego · May 10",
          originAirport: "SFO",
          destinationCode: "SAN",
          departDate: new Date(2027, 4, 10),
        },
        { fillFromDestination: true }
      )
    );
    act(() => result.current.setters.setTripType("one_way"));
    expect(result.current.formData.trackHotels).toBe(false);

    act(() => {
      result.current.setters.setTrackHotels(true);
      result.current.setters.setCity("San Diego");
      result.current.setters.setCheckIn(new Date(2027, 4, 10));
      result.current.setters.setCheckOut(new Date(2027, 4, 13));
    });
    const payload = result.current.getPayload();
    expect(payload.track_hotels).toBe(true);
    expect(payload.hotel_prefs?.check_in).toBe("2027-05-10");
    expect(payload.hotel_prefs?.check_out).toBe("2027-05-13");
  });

  const savedOneWay = (check_in: string | null, check_out: string | null) =>
    tripDetailToFormData({
      id: "t-ow",
      name: "Trip",
      origin_airport: "SFO",
      destination_code: "SAN",
      depart_date: "2027-06-01",
      return_date: null,
      is_round_trip: false,
      adults: 1,
      track_flights: true,
      track_hotels: true,
      hotel_prefs: {
        rooms: 1,
        adults_per_room: 1,
        city: "San Diego",
        room_selection_mode: "cheapest",
        preferred_room_types: [],
        preferred_views: [],
        min_star_rating: null,
        check_in,
        check_out,
      },
    } as unknown as TripDetail);

  it.each([
    ["the default stay follows a new departure", "2027-06-01", "2027-06-02", "2027-06-10", "2027-06-11"],
    ["a trip saved without dates gets the default stay", null, null, "2027-06-10", "2027-06-11"],
    ["dates the traveler chose stay put", "2027-06-12", "2027-06-15", "2027-06-12", "2027-06-15"],
  ])("editing a one-way trip: %s", (_name, savedIn, savedOut, sentIn, sentOut) => {
    const { result } = renderHook(() => useTripForm(undefined, { autoUpdateName: true }));
    act(() => result.current.seedForm(savedOneWay(savedIn, savedOut)));
    act(() => result.current.setters.setDepartDate(new Date(2027, 5, 10)));
    const { hotel_prefs } = result.current.getPayload();
    expect(hotel_prefs?.check_in).toBe(sentIn);
    expect(hotel_prefs?.check_out).toBe(sentOut);
  });

  it("refuses one-way hotel dates that end before they start", () => {
    const { result } = renderHook(() => useTripForm());
    act(() => result.current.seedForm(savedOneWay("2027-06-12", "2027-06-15")));
    act(() => result.current.setters.setCheckOut(new Date(2027, 5, 11)));
    act(() => void result.current.validate());
    expect(result.current.errors.hotelDates).toBe("Check-out must be after check-in");
  });
});
