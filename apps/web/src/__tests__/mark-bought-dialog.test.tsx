import { renderHook } from "@testing-library/react";
import { useLastRequest, type MarkBoughtRequest } from "@/components/aurora/mark-bought-dialog";

const flights: MarkBoughtRequest = {
  kind: "flight",
  draft: { label: "UA508", price: "142", purchasedOn: "2026-12-10" },
};
const hotel: MarkBoughtRequest = {
  kind: "hotel",
  draft: { label: "Eviva", price: "538", purchasedOn: "2026-12-10" },
};

describe("useLastRequest", () => {
  it("keeps the last request while the dialog closes, so its content doesn't blank mid-animation", () => {
    const { result, rerender } = renderHook(({ request }) => useLastRequest(request), {
      initialProps: { request: flights as MarkBoughtRequest | null },
    });
    expect(result.current.request).toBe(flights);
    const openKey = result.current.key;

    rerender({ request: null });
    expect(result.current.request).toBe(flights);
    expect(result.current.key).toBe(openKey);
  });

  it("starts a fresh form for each new request, even of the same side", () => {
    const { result, rerender } = renderHook(({ request }) => useLastRequest(request), {
      initialProps: { request: flights as MarkBoughtRequest | null },
    });
    const first = result.current.key;
    rerender({ request: null });
    rerender({ request: { ...flights } });
    expect(result.current.key).not.toBe(first);
    rerender({ request: hotel });
    expect(result.current.request).toBe(hotel);
  });

  it("is empty before anything was requested", () => {
    const { result } = renderHook(() => useLastRequest(null));
    expect(result.current.request).toBeNull();
  });
});
