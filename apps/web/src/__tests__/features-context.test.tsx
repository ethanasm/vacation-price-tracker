import { render, screen, waitFor } from "@testing-library/react";
import { FeaturesProvider, useFeatures } from "@/context/FeaturesContext";

const mockUseAuth = jest.fn();
jest.mock("@/context/AuthContext", () => ({ useAuth: () => mockUseAuth() }));

const mockGet = jest.fn();
jest.mock("@/lib/api", () => ({ api: { features: { get: () => mockGet() } } }));

function Probe() {
  const { multiCityTrips, ready } = useFeatures();
  return <span data-testid="probe">{`${ready}:${multiCityTrips}`}</span>;
}

const probe = () => screen.getByTestId("probe").textContent;

describe("FeaturesProvider", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseAuth.mockReturnValue({ isAuthenticated: true });
  });

  it("is not ready, then reports the server's flags", async () => {
    mockGet.mockResolvedValue({ multi_city_trips: true });
    render(
      <FeaturesProvider>
        <Probe />
      </FeaturesProvider>,
    );
    expect(probe()).toBe("false:false");
    await waitFor(() => expect(probe()).toBe("true:true"));
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it("reads false when the fetch fails", async () => {
    mockGet.mockRejectedValue(new Error("down"));
    render(
      <FeaturesProvider>
        <Probe />
      </FeaturesProvider>,
    );
    await waitFor(() => expect(probe()).toBe("true:false"));
  });

  it("does not fetch while signed out", () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: false });
    render(
      <FeaturesProvider>
        <Probe />
      </FeaturesProvider>,
    );
    expect(mockGet).not.toHaveBeenCalled();
    expect(probe()).toBe("false:false");
  });

  it("outside a provider reads off and refresh does nothing", async () => {
    let refresh: (() => Promise<void>) | undefined;
    function Grab() {
      refresh = useFeatures().refresh;
      return <Probe />;
    }
    render(<Grab />);
    expect(probe()).toBe("false:false");
    await expect(refresh?.()).resolves.toBeUndefined();
  });
});
