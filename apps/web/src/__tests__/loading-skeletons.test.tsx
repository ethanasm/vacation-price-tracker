/**
 * @jest-environment jsdom
 */
import { act, render, screen } from "@testing-library/react";

// Mock CSS modules
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
jest.mock("../app/trips/page.module.css", () =>
  new Proxy({}, { get: (_, prop) => String(prop) })
);
jest.mock("../app/trips/[tripId]/page.module.css", () =>
  new Proxy({}, { get: (_, prop) => String(prop) })
);
jest.mock("../app/trips/new/page.module.css", () =>
  new Proxy({}, { get: (_, prop) => String(prop) })
);

import TripsLoading from "../app/trips/loading";
import TripDetailLoading from "../app/trips/[tripId]/loading";
import NewTripLoading from "../app/trips/new/loading";
import EditTripLoading from "../app/trips/[tripId]/edit/loading";
import ReviewLoading from "../app/trips/review/loading";
import SettingsLoading from "../app/trips/settings/loading";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

const mockFeatures = { ready: true, failed: false, refresh: jest.fn() };
jest.mock("@/context/FeaturesContext", () => ({ useFeatures: () => mockFeatures }));

describe("Loading skeletons", () => {
  it.each([[false, true], [true, false]])("after eight seconds, switches known: %s, offers Try again: %s", (ready, offers) => {
    jest.useFakeTimers();
    mockFeatures.ready = ready;
    try {
      render(<TripsLoading />);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      act(() => jest.advanceTimersByTime(8_000));
      expect(screen.queryByRole("button", { name: "Try again" }) !== null).toBe(offers);
    } finally {
      mockFeatures.ready = true;
      jest.useRealTimers();
    }
  });

  it("names Review prices, not the trips list", () => {
    render(<ReviewLoading />);
    expect(screen.getByRole("heading", { level: 1, name: "Review prices" })).toBeInTheDocument();
  });

  it("renders trips dashboard loading skeleton", () => {
    const { container } = render(<TripsLoading />);
    expect(container.firstChild).toBeTruthy();
  });

  it("renders trip detail loading skeleton", () => {
    const { container } = render(<TripDetailLoading />);
    expect(container.firstChild).toBeTruthy();
  });

  it("renders new trip loading skeleton", () => {
    const { container } = render(<NewTripLoading />);
    expect(container.firstChild).toBeTruthy();
  });

  it("renders edit trip loading skeleton", () => {
    const { container } = render(<EditTripLoading />);
    expect(container.firstChild).toBeTruthy();
  });

  it("renders settings loading skeleton without flashing the trips list skeleton", () => {
    render(<SettingsLoading />);
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByText("Your trips")).not.toBeInTheDocument();
  });
});
