import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TRIP_QUESTIONS, TripChat } from "@/components/trip/trip-chat";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));

const mockFetch = jest.fn();
const originalFetch = global.fetch;
beforeAll(() => {
  global.fetch = mockFetch;
});
afterAll(() => {
  global.fetch = originalFetch;
});

const DONE = { type: "done", thread_id: "c1" };
const toolRan = (name: string, result: object, success = true) => [
  { type: "tool_call", tool_call: { id: "call", name, arguments: "{}" } },
  { type: "tool_result", tool_result: { tool_call_id: "call", name, result, success } },
];
/** The next answer the assistant streams. */
function answers(...chunks: object[]) {
  const text = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
  mockFetch.mockImplementation(async () => {
    let sent = false;
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: async () => {
            if (sent) return { done: true };
            sent = true;
            return { done: false, value: new TextEncoder().encode(text) };
          },
          releaseLock: () => undefined,
        }),
      },
    };
  });
}
const chatCalls = () => mockFetch.mock.calls.filter(([url]) => String(url).endsWith("/v1/chat/messages"));
const bodies = () => chatCalls().map(([, init]) => JSON.parse(init.body));

const handlers = { onClose: jest.fn(), onTripChanged: jest.fn(), onTripDeleted: jest.fn() };
const chat = (question: { id: number; text: string } | null = null) => (
  <TripChat tripId="t1" question={question} {...handlers} />
);

beforeEach(() => {
  jest.clearAllMocks();
  answers({ type: "content", content: "It is the lowest in 21 days." }, DONE);
});

describe("TripChat", () => {
  it("starts with the trip's questions and sends one about this trip", async () => {
    render(chat());
    for (const text of TRIP_QUESTIONS) expect(screen.getByRole("button", { name: text })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "What changed this week?" }));
    expect(await screen.findByText("It is the lowest in 21 days.")).toBeInTheDocument();
    expect(bodies()).toEqual([expect.objectContaining({ message: "What changed this week?", trip_id: "t1" })]);
  });

  it("asks a question from the page once, and again when its button is pressed again", async () => {
    const { rerender } = render(chat({ id: 1, text: "Should I book now?" }));
    await screen.findByText("It is the lowest in 21 days.");
    rerender(chat({ id: 1, text: "Should I book now?" }));
    expect(bodies()).toHaveLength(1);
    rerender(chat({ id: 2, text: "Should I book now?" }));
    await waitFor(() => expect(bodies()).toHaveLength(2));
  });

  it("reads the trip again after the assistant changed it, not after it only looked", async () => {
    answers(...toolRan("get_trip_details", { trip_id: "t1" }), DONE);
    const { rerender } = render(chat({ id: 1, text: "Should I book now?" }));
    await waitFor(() => expect(bodies()).toHaveLength(1));
    expect(handlers.onTripChanged).not.toHaveBeenCalled();

    answers(...toolRan("pause_trip", { trip_id: "t1" }), DONE);
    rerender(chat({ id: 2, text: "Pause it" }));
    await waitFor(() => expect(handlers.onTripChanged).toHaveBeenCalledTimes(1));
  });

  it("leaves the page only when this trip was deleted", async () => {
    answers(...toolRan("delete_trip", { trip_id: "t2" }), ...toolRan("delete_trip", { trip_id: "t1" }, false), DONE);
    const { rerender } = render(chat({ id: 1, text: "Delete the other trip" }));
    await waitFor(() => expect(bodies()).toHaveLength(1));
    expect(handlers.onTripDeleted).not.toHaveBeenCalled();

    answers(...toolRan("delete_trip", { trip_id: "t1" }), DONE);
    rerender(chat({ id: 2, text: "Delete this trip" }));
    await waitFor(() => expect(handlers.onTripDeleted).toHaveBeenCalledTimes(1));
  });
});
