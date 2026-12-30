import { act, render, screen } from "@testing-library/react";
import { SlimBar } from "@/components/shell/slim-bar";

type Notify = (entries: { isIntersecting: boolean; boundingClientRect: { top: number } }[]) => void;
let notify: Notify;
const disconnect = jest.fn();
const original = globalThis.IntersectionObserver;

beforeEach(() => {
  globalThis.IntersectionObserver = jest.fn((callback: Notify) => {
    notify = callback;
    return { observe: jest.fn(), disconnect };
  }) as unknown as typeof IntersectionObserver;
});
afterEach(() => {
  globalThis.IntersectionObserver = original;
});

const bar = <SlimBar back={{ href: "/trips", label: "Trips" }} title="SFO LIS" aside="$3,166" />;

describe("SlimBar", () => {
  it("shows once the band has scrolled off the top, and hides when it is back", () => {
    const { unmount } = render(bar);
    expect(screen.queryByTestId("slim-bar")).not.toBeInTheDocument();
    act(() => notify([{ isIntersecting: false, boundingClientRect: { top: -20 } }]));
    expect(screen.getByTestId("slim-bar")).toHaveTextContent("SFO LIS$3,166");
    expect(screen.getByRole("link", { name: "Trips" })).toHaveAttribute("href", "/trips");
    act(() => notify([{ isIntersecting: true, boundingClientRect: { top: 80 } }]));
    expect(screen.queryByTestId("slim-bar")).not.toBeInTheDocument();
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("stays away when the band's end is below the window", () => {
    render(bar);
    act(() => notify([{ isIntersecting: false, boundingClientRect: { top: 900 } }]));
    expect(screen.queryByTestId("slim-bar")).not.toBeInTheDocument();
  });

  it("does nothing in a browser without IntersectionObserver", () => {
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    render(bar);
    expect(screen.queryByTestId("slim-bar")).not.toBeInTheDocument();
  });
});
