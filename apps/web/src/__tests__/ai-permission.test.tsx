import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TripChat } from "@/components/trip/trip-chat";
import { AuthProvider } from "@/context/AuthContext";
import { AI_SHARING } from "@/lib/ai-sharing";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockToastError = jest.fn();
jest.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => mockToastError(...args), success: jest.fn() } }));

const originalFetch = global.fetch;
const mockFetch = jest.fn();
/** What the server has saved, as `GET /v1/auth/me` answers it. */
let saved: boolean | null;
let saveWorks: boolean;
let chatAnswer: object;

const ok = (body: object) => ({ ok: true, status: 200, json: async () => body });
const refusal = {
  ok: false,
  status: 403,
  json: async () => ({ type: "https://x.dev/problems/ai-permission-needed", detail: "Allow it first." }),
};

beforeEach(() => {
  jest.clearAllMocks();
  saved = null;
  saveWorks = true;
  chatAnswer = refusal;
  global.fetch = mockFetch;
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/auth/me")) return ok({ id: "u1", email: "a@b.com", ai_sharing_allowed: saved });
    if (url.endsWith("/v1/users/preferences")) {
      if (!saveWorks) return { ok: false, status: 500, json: async () => ({}) };
      saved = JSON.parse(String(init?.body)).ai_sharing_allowed;
      return ok({});
    }
    if (url.endsWith("/v1/chat/messages")) return chatAnswer;
    return ok({ data: [] });
  });
});
afterAll(() => {
  global.fetch = originalFetch;
});

const sent = () => mockFetch.mock.calls.filter(([url]) => String(url).endsWith("/v1/chat/messages"));
const onAsked = jest.fn();
const QUESTION = { text: "Should I book now?" };
const show = (question: { text: string } | null = null) =>
  render(
    <AuthProvider>
      <TripChat
        tripId="t1"
        question={question}
        onAsked={onAsked}
        onBusyChange={jest.fn()}
        onClose={jest.fn()}
        onTripChanged={jest.fn()}
        onTripDeleted={jest.fn()}
      />
    </AuthProvider>,
  );
const press = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));

describe("asking before anything goes to the AI companies", () => {
  it("names who gets the data and what is sent, with nowhere to type until there is an answer", async () => {
    show(QUESTION);
    const ask = await screen.findByTestId("ai-permission");
    expect(ask).toHaveTextContent("Groq");
    expect(ask).toHaveTextContent("Langfuse");
    for (const item of AI_SHARING.sent) expect(within(ask).getByText(item)).toBeInTheDocument();
    expect(within(ask).getByRole("link", { name: AI_SHARING.privacy })).toHaveAttribute("href", "/privacy");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(sent()).toHaveLength(0);
  });

  it("sends the question that was waiting once the user allows it", async () => {
    show(QUESTION);
    await press(AI_SHARING.allow);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(saved).toBe(true);
  });

  it("drops the question on a no, and asks again only when the user wants to", async () => {
    show(QUESTION);
    await press(AI_SHARING.refuse);
    expect(await screen.findByText(AI_SHARING.offTitle)).toBeInTheDocument();
    expect(saved).toBe(false);
    expect(onAsked).toHaveBeenCalledTimes(1);
    expect(sent()).toHaveLength(0);
    // Focus follows what replaced the button, so Escape and Tab still work in the drawer.
    expect(screen.getByRole("region", { name: AI_SHARING.offTitle })).toHaveFocus();

    await press(AI_SHARING.reconsider);
    expect(screen.getByTestId("ai-permission")).toHaveFocus();
    await press(AI_SHARING.allow);
    expect(await screen.findByRole("textbox")).toHaveFocus();
  });

  it("keeps asking, and sends nothing, when the answer could not be saved", async () => {
    saveWorks = false;
    show(QUESTION);
    await press(AI_SHARING.allow);
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(AI_SHARING.saveFailed, expect.anything()));
    expect(screen.getByTestId("ai-permission")).toHaveFocus();
    expect(sent()).toHaveLength(0);
  });

  it("asks again when AI was turned off while a reply was being written", async () => {
    saved = true;
    const lines = [
      { type: "tool_call", tool_call: { id: "c1", name: "list_trips", arguments: "{}" } },
      { type: "error", error: "The assistant is off.", code: "ai_permission_needed" },
    ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
    const read = jest
      .fn()
      .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(lines.join("")) })
      .mockResolvedValue({ done: true });
    chatAnswer = { ok: true, status: 200, body: { getReader: () => ({ read, releaseLock: jest.fn(), cancel: jest.fn() }) } };
    show();
    await screen.findByRole("textbox");
    saved = false;
    await press("Should I book now?");
    expect(await screen.findByText(AI_SHARING.offTitle)).toBeInTheDocument();
  });

  it("asks again when the server refuses because it was turned off somewhere else", async () => {
    saved = true;
    show();
    await screen.findByRole("textbox");
    saved = false;
    await press("Should I book now?");
    expect(await screen.findByText(AI_SHARING.offTitle)).toBeInTheDocument();
  });
});
