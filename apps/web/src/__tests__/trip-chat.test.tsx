import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TRIP_QUESTIONS, TripChat } from "@/components/trip/trip-chat";

// The assistant is allowed; ai-permission.test.tsx covers asking for it.
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { ai_sharing_allowed: true }, setAiSharing: jest.fn() }),
}));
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

const handlers = { onAsked: jest.fn(), onBusyChange: jest.fn(), onClose: jest.fn(), onTripChanged: jest.fn(), onTripDeleted: jest.fn() };
const chat = (question: { text: string } | null = null) => (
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
    const asked = { text: "Should I book now?" };
    const { rerender } = render(chat(asked));
    await screen.findByText("It is the lowest in 21 days.");
    rerender(chat(asked));
    expect(bodies()).toHaveLength(1);
    // The page forgets a question once it is taken, so a remount can't ask it again.
    expect(handlers.onAsked).toHaveBeenCalledTimes(1);
    rerender(chat({ text: "Should I book now?" }));
    await waitFor(() => expect(bodies()).toHaveLength(2));
  });

  it("does not cut off a reply being written with a second question", async () => {
    let finish: (value: object) => void = () => undefined;
    const reply = new Promise<object>((resolve) => {
      finish = resolve;
    });
    mockFetch.mockImplementation((_url, init) => {
      init.signal.addEventListener("abort", () => finish({ ok: false, status: 500, json: async () => ({}) }));
      return reply;
    });
    const { rerender } = render(chat({ text: "Should I book now?" }));
    await waitFor(() => expect(handlers.onBusyChange).toHaveBeenLastCalledWith(true));
    rerender(chat({ text: "What changed this week?" }));
    expect(chatCalls()).toHaveLength(1);
    expect(chatCalls()[0][1].signal.aborted).toBe(false);

    finish({ ok: false, status: 500, json: async () => ({ detail: "Down" }) });
    await waitFor(() => expect(handlers.onBusyChange).toHaveBeenLastCalledWith(false));
  });

  it("reads the trip again after the assistant changed it, not after it only looked", async () => {
    answers(...toolRan("get_trip_details", { trip_id: "t1" }), DONE);
    const { rerender } = render(chat({ text: "Should I book now?" }));
    await waitFor(() => expect(bodies()).toHaveLength(1));
    expect(handlers.onTripChanged).not.toHaveBeenCalled();

    answers(...toolRan("pause_trip", { trip_id: "t1" }), DONE);
    rerender(chat({ text: "Pause it" }));
    await waitFor(() => expect(handlers.onTripChanged).toHaveBeenCalledTimes(1));
  });

  it("leaves the page only when this trip was deleted", async () => {
    answers(...toolRan("delete_trip", { trip_id: "t2" }), ...toolRan("delete_trip", { trip_id: "t1" }, false), DONE);
    const { rerender } = render(chat({ text: "Delete the other trip" }));
    await waitFor(() => expect(bodies()).toHaveLength(1));
    expect(handlers.onTripDeleted).not.toHaveBeenCalled();

    answers(...toolRan("delete_trip", { trip_id: "t1" }), DONE);
    rerender(chat({ text: "Delete this trip" }));
    await waitFor(() => expect(handlers.onTripDeleted).toHaveBeenCalledTimes(1));
  });
});
