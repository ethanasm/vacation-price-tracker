import * as React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatPanel } from "../../../components/chat/chat-panel";
import { ChatProvider } from "../../../lib/chat-provider";

// Mock next/navigation
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

// Mock the api module for ThreadHistoryDropdown
const mockListConversations = jest.fn();
jest.mock("../../../lib/api", () => ({
  api: {
    chat: {
      listConversations: (...args: unknown[]) => mockListConversations(...args),
    },
  },
}));

// Mock fetch globally
const mockFetch = jest.fn();
global.fetch = mockFetch;

// jsdom has no scrollTo
const mockScrollTo = jest.fn();
Element.prototype.scrollTo = mockScrollTo;

// Helper to create mock SSE stream
function createMockSSEStream(
  chunks: Array<{ type: string; [key: string]: unknown }>
) {
  const lines = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
  lines.push("data: [DONE]\n\n");
  const text = lines.join("");

  let position = 0;

  return {
    ok: true,
    body: {
      getReader: () => ({
        read: async () => {
          if (position >= text.length) {
            return { done: true, value: undefined };
          }
          const chunk = text.slice(position, position + 100);
          position += 100;
          return {
            done: false,
            value: new TextEncoder().encode(chunk),
          };
        },
      }),
    },
  };
}

// Wrapper component with provider
function renderWithProvider(
  ui: React.ReactElement,
  { api = "/api/chat" } = {}
) {
  return render(<ChatProvider api={api}>{ui}</ChatProvider>);
}

describe("ChatPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Default mock for conversations list
    mockListConversations.mockResolvedValue({ data: [] });
  });

  it("follows a new message by scrolling its own list, never the page behind it", async () => {
    mockFetch.mockResolvedValueOnce(createMockSSEStream([{ type: "content", content: "Hello there" }]));
    renderWithProvider(<ChatPanel />);
    await userEvent.type(screen.getByRole("textbox"), "Hi{Enter}");
    await screen.findByText("Hello there");
    expect(mockScrollTo).toHaveBeenCalled();
    expect(mockScrollTo.mock.contexts[0]).toHaveClass("overflow-y-auto");
  });

  describe("rendering", () => {
    it("renders header with title", () => {
      renderWithProvider(<ChatPanel />);

      expect(screen.getByText("Assistant")).toBeInTheDocument();
    });

    it("renders chat input", () => {
      renderWithProvider(<ChatPanel />);

      expect(
        screen.getByRole("textbox", { name: /message input/i })
      ).toBeInTheDocument();
    });

    it("renders empty state when no messages", () => {
      renderWithProvider(<ChatPanel />);

      expect(screen.getByText("Start a conversation")).toBeInTheDocument();
    });

    it("applies custom className", () => {
      const { container } = renderWithProvider(
        <ChatPanel className="custom-panel-class" />
      );

      expect(container.firstChild).toHaveClass("custom-panel-class");
    });
  });

  describe("close button", () => {
    it("does not show close button by default", () => {
      renderWithProvider(<ChatPanel />);

      expect(
        screen.queryByRole("button", { name: /close chat/i })
      ).not.toBeInTheDocument();
    });

    it("shows close button when showCloseButton is true", () => {
      renderWithProvider(<ChatPanel showCloseButton onClose={() => {}} />);

      expect(
        screen.getByRole("button", { name: /close chat/i })
      ).toBeInTheDocument();
    });

    it("calls onClose when close button clicked", async () => {
      const onClose = jest.fn();
      const user = userEvent.setup();

      renderWithProvider(<ChatPanel showCloseButton onClose={onClose} />);

      await user.click(screen.getByRole("button", { name: /close chat/i }));

      expect(onClose).toHaveBeenCalled();
    });

    it("does not show close button if onClose is not provided", () => {
      renderWithProvider(<ChatPanel showCloseButton />);

      expect(
        screen.queryByRole("button", { name: /close chat/i })
      ).not.toBeInTheDocument();
    });
  });

  describe("clear button", () => {
    it("does not show clear button when no messages", () => {
      renderWithProvider(<ChatPanel />);

      expect(
        screen.queryByRole("button", { name: /clear chat/i })
      ).not.toBeInTheDocument();
    });

    it("shows clear button when there are messages", async () => {
      mockFetch.mockResolvedValueOnce(
        createMockSSEStream([{ type: "content", content: "Hello!" }])
      );

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hi{Enter}");

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /clear chat/i })
        ).toBeInTheDocument();
      });
    });

    it("clears messages when clear button clicked", async () => {
      mockFetch.mockResolvedValueOnce(
        createMockSSEStream([{ type: "content", content: "Hello!" }])
      );

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hi{Enter}");

      await waitFor(() => {
        expect(screen.getByText("Hello!")).toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: /clear chat/i }));

      expect(screen.getByText("Start a conversation")).toBeInTheDocument();
    });
  });

  describe("message flow", () => {
    it("displays sent message", async () => {
      mockFetch.mockResolvedValueOnce(
        createMockSSEStream([{ type: "content", content: "Hi there!" }])
      );

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello world{Enter}");

      await waitFor(() => {
        expect(screen.getByText("Hello world")).toBeInTheDocument();
      });
    });

    it("displays assistant response", async () => {
      mockFetch.mockResolvedValueOnce(
        createMockSSEStream([
          { type: "content", content: "How can I " },
          { type: "content", content: "help you?" },
        ])
      );

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(screen.getByText("How can I help you?")).toBeInTheDocument();
      });
    });

    it("displays tool calls", async () => {
      mockFetch.mockResolvedValueOnce(
        createMockSSEStream([
          {
            type: "tool_call",
            tool_call: {
              id: "call-1",
              name: "list_trips",
              arguments: "{}",
            },
          },
          { type: "content", content: "Here are your trips." },
        ])
      );

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Show my trips{Enter}");

      await waitFor(() => {
        expect(screen.getByText("Looking at your trips")).toBeInTheDocument();
        expect(screen.getByText("Here are your trips.")).toBeInTheDocument();
      });
    });
  });

  describe("loading state", () => {
    it("shows thinking indicator while loading", async () => {
      let resolveStream: () => void = () => {};
      const streamPromise = new Promise<void>((resolve) => {
        resolveStream = resolve;
      });

      const mockStream = {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => {
              await streamPromise;
              return { done: true, value: undefined };
            },
          }),
        },
      };
      mockFetch.mockResolvedValueOnce(mockStream);

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });

      // Start typing and sending
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(screen.getByText("Thinking")).toBeInTheDocument();
      });

      // Clean up
      if (resolveStream) resolveStream();
    });

    it("disables input while loading", async () => {
      let resolveStream: () => void = () => {};
      const streamPromise = new Promise<void>((resolve) => {
        resolveStream = resolve;
      });

      const mockStream = {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => {
              await streamPromise;
              return { done: true, value: undefined };
            },
          }),
        },
      };
      mockFetch.mockResolvedValueOnce(mockStream);

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(input).toBeDisabled();
      });

      // Clean up
      if (resolveStream) resolveStream();
    });
  });

  describe("error handling", () => {
    it("displays error message on failure", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(screen.getByText("Something went wrong")).toBeInTheDocument();
        expect(screen.getByText("Network error")).toBeInTheDocument();
      });
    });

    it("shows retry button on error", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Connection failed"));

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /try again/i })
        ).toBeInTheDocument();
      });
    });

    it("retries on retry button click", async () => {
      mockFetch.mockRejectedValueOnce(new Error("First failure"));
      mockFetch.mockResolvedValueOnce(
        createMockSSEStream([{ type: "content", content: "Success!" }])
      );

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(screen.getByText("Something went wrong")).toBeInTheDocument();
      });

      await user.click(screen.getByRole("button", { name: /try again/i }));

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe("thread history button", () => {
    it("renders thread history button", () => {
      renderWithProvider(<ChatPanel />);

      expect(
        screen.getByRole("button", { name: /chat history/i })
      ).toBeInTheDocument();
    });

    it("opens dropdown and shows conversations on click", async () => {
      mockListConversations.mockResolvedValue({
        data: [
          {
            id: "thread-1",
            title: "Paris Trip Planning",
            created_at: "2024-01-01T00:00:00Z",
            updated_at: "2024-01-02T00:00:00Z",
          },
        ],
      });

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      await user.click(screen.getByRole("button", { name: /chat history/i }));

      await waitFor(() => {
        expect(screen.getByText("Paris Trip Planning")).toBeInTheDocument();
      });
    });

    it("shows 'Untitled conversation' for conversations without title", async () => {
      mockListConversations.mockResolvedValue({
        data: [
          {
            id: "thread-1",
            title: null,
            created_at: "2024-01-01T00:00:00Z",
            updated_at: "2024-01-02T00:00:00Z",
          },
        ],
      });

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      await user.click(screen.getByRole("button", { name: /chat history/i }));

      await waitFor(() => {
        expect(screen.getByText("Untitled conversation")).toBeInTheDocument();
      });
    });

    it("shows empty state when no conversations", async () => {
      mockListConversations.mockResolvedValue({ data: [] });

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      await user.click(screen.getByRole("button", { name: /chat history/i }));

      await waitFor(() => {
        expect(screen.getByText("No conversations yet")).toBeInTheDocument();
      });
    });

    it("disables history button while loading", async () => {
      let resolveStream: () => void = () => {};
      const streamPromise = new Promise<void>((resolve) => {
        resolveStream = resolve;
      });

      const mockStream = {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => {
              await streamPromise;
              return { done: true, value: undefined };
            },
          }),
        },
      };
      mockFetch.mockResolvedValueOnce(mockStream);

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /chat history/i })
        ).toBeDisabled();
      });

      // Clean up
      resolveStream();
    });
  });

  describe("new thread button", () => {
    it("renders new thread button", () => {
      renderWithProvider(<ChatPanel />);

      expect(
        screen.getByRole("button", { name: /new thread/i })
      ).toBeInTheDocument();
    });

    it("clears messages and starts new thread when clicked", async () => {
      mockFetch.mockResolvedValueOnce(
        createMockSSEStream([{ type: "content", content: "Hello!" }])
      );

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      // Send a message first
      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hi{Enter}");

      await waitFor(() => {
        expect(screen.getByText("Hello!")).toBeInTheDocument();
      });

      // Click new thread button
      await user.click(screen.getByRole("button", { name: /new thread/i }));

      // Messages should be cleared
      expect(screen.getByText("Start a conversation")).toBeInTheDocument();
    });

    it("disables new thread button while loading", async () => {
      let resolveStream: () => void = () => {};
      const streamPromise = new Promise<void>((resolve) => {
        resolveStream = resolve;
      });

      const mockStream = {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => {
              await streamPromise;
              return { done: true, value: undefined };
            },
          }),
        },
      };
      mockFetch.mockResolvedValueOnce(mockStream);

      const user = userEvent.setup();
      renderWithProvider(<ChatPanel />);

      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.type(input, "Hello{Enter}");

      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /new thread/i })
        ).toBeDisabled();
      });

      // Clean up
      resolveStream();
    });
  });

  describe("failure", () => {
    it("shows the failure block with Try again, which resends the last message", async () => {
      const user = userEvent.setup();
      mockFetch
        .mockResolvedValueOnce({
          ok: false,
          status: 500,
          json: async () => ({ detail: "The assistant could not be reached." }),
        })
        .mockResolvedValueOnce(
          createMockSSEStream([{ type: "content", content: "Back again" }])
        );

      renderWithProvider(<ChatPanel />);
      await user.type(
        screen.getByRole("textbox", { name: /message input/i }),
        "What changed on Hawaii?{Enter}"
      );

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Something went wrong");
      expect(alert).toHaveTextContent("The assistant could not be reached.");

      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    });
  });

  describe("daily assistant limit", () => {
    it("shows the limit notice with the reset time and turns sending off", async () => {
      const user = userEvent.setup();
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({
          type: "https://vacation-price-tracker.dev/problems/daily-limit-reached",
          detail: "You've reached today's assistant limit. It resets at midnight UTC.",
          limit: "assistant",
          retry_after: 3600,
        }),
      });

      renderWithProvider(<ChatPanel />);
      await user.type(
        screen.getByRole("textbox", { name: /message input/i }),
        "Track a trip to Maui{Enter}"
      );

      const notice = await screen.findByTestId("chat-daily-limit");
      expect(notice).toHaveTextContent("Daily limit reached");
      expect(notice).toHaveTextContent(
        /You've reached today's assistant limit\. It resets at midnight UTC\. Resets at \d{1,2}[:.]\d{2}/
      );
      // Not the generic failure block, and no retry.
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

      const input = screen.getByRole("textbox", { name: /message input/i });
      expect(input).toBeDisabled();
      expect(input).toHaveAttribute("placeholder", "Daily limit reached");
      expect(screen.getByRole("button", { name: /send message/i })).toBeDisabled();
    });
  });

  describe("drawer presentation", () => {
    type Listener = (e: MediaQueryListEvent) => void;
    let listeners: Listener[];
    let matches: boolean;
    const originalMatchMedia = window.matchMedia;

    function setWidth(px: number) {
      matches = px < 1100;
      act(() => {
        for (const l of listeners) l({ matches } as MediaQueryListEvent);
      });
    }

    beforeEach(() => {
      listeners = [];
      matches = false;
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: jest.fn((query: string) => ({
          media: query,
          get matches() {
            return matches;
          },
          addEventListener: (_: string, l: Listener) => listeners.push(l),
          removeEventListener: (_: string, l: Listener) => {
            listeners = listeners.filter((x) => x !== l);
          },
        })),
      });
      // jsdom lays nothing out; report the panel as rendered (visible).
      jest
        .spyOn(Element.prototype, "getClientRects")
        .mockReturnValue([{}] as unknown as DOMRectList);
    });

    afterEach(() => {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
      jest.restoreAllMocks();
    });

    it("is a plain column at 1180", () => {
      renderWithProvider(<ChatPanel showCloseButton onClose={jest.fn()} />);
      const panel = screen.getByTestId("chat-panel");
      expect(panel).toHaveAttribute("data-presentation", "column");
      expect(panel).not.toHaveAttribute("role");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("resizing from 1180 to 820 while open keeps it open as a drawer with focus inside", () => {
      const onClose = jest.fn();
      renderWithProvider(<ChatPanel showCloseButton onClose={onClose} />);
      expect(screen.getByTestId("chat-panel")).not.toContainElement(
        document.activeElement as HTMLElement
      );

      setWidth(820);

      const dialog = screen.getByRole("dialog", { name: "Assistant" });
      expect(dialog).toHaveAttribute("aria-modal", "true");
      expect(dialog).toHaveAttribute("data-presentation", "drawer");
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(screen.getByRole("textbox", { name: /message input/i })).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("leaves focus where it is when it was already inside", async () => {
      const user = userEvent.setup();
      renderWithProvider(<ChatPanel showCloseButton onClose={jest.fn()} />);
      const input = screen.getByRole("textbox", { name: /message input/i });
      await user.click(input);

      setWidth(820);
      expect(document.activeElement).toBe(input);
    });

    it("closes on Escape and on the scrim, and keeps Tab inside", async () => {
      const user = userEvent.setup();
      const onClose = jest.fn();
      matches = true;
      renderWithProvider(<ChatPanel showCloseButton onClose={onClose} />);
      const dialog = screen.getByRole("dialog", { name: "Assistant" });
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: /message input/i }));

      // Shift+Tab from the panel itself wraps to the last control.
      act(() => dialog.focus());
      await user.keyboard("{Shift>}{Tab}{/Shift}");
      const close = screen.getByRole("button", { name: "Close chat" });
      const enabled = Array.from(
        dialog.querySelectorAll<HTMLElement>("button:not([disabled]), textarea:not([disabled])")
      );
      const last = enabled[enabled.length - 1];
      expect(document.activeElement).toBe(last);

      // Tab from the last control wraps to the first.
      await user.tab();
      expect(document.activeElement).toBe(enabled[0]);

      close.focus();
      await user.keyboard("{Escape}");
      expect(onClose).toHaveBeenCalledTimes(1);

      await user.click(screen.getByTestId("chat-scrim"));
      expect(onClose).toHaveBeenCalledTimes(2);
    });

    describe("focus on close", () => {
      // Hidden hosts report no boxes, as in a browser.
      beforeEach(() => {
        jest
          .spyOn(Element.prototype, "getClientRects")
          .mockImplementation(function (this: Element) {
            return (this.closest("[hidden]") ? [] : [{}]) as unknown as DOMRectList;
          });
      });

      function Host({ opener }: { opener: "kept" | "floating" }) {
        const [open, setOpen] = React.useState(false);
        return (
          <>
            {opener === "kept" ? (
              <button type="button" onClick={() => setOpen(true)}>Open chat</button>
            ) : (
              !open && (
                <button type="button" data-floating-chat-toggle onClick={() => setOpen(true)}>
                  Chat
                </button>
              )
            )}
            <div hidden={!open}>
              <ChatPanel showCloseButton onClose={() => setOpen(false)} />
            </div>
          </>
        );
      }

      it("opens on the composer and returns focus to the opener on Escape", async () => {
        const user = userEvent.setup();
        matches = true;
        renderWithProvider(<Host opener="kept" />);
        await user.click(screen.getByRole("button", { name: "Open chat" }));
        expect(document.activeElement).toBe(screen.getByRole("textbox", { name: /message input/i }));
        await user.keyboard("{Escape}");
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open chat" }));
      });

      it("falls back to the remounted Chat button when the opener is gone", async () => {
        const user = userEvent.setup();
        matches = true;
        renderWithProvider(<Host opener="floating" />);
        await user.click(screen.getByRole("button", { name: "Chat" }));
        await user.click(screen.getByRole("button", { name: "Close chat" }));
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "Chat" }));
      });

      it("keeps focus inside when widened into the column", async () => {
        const user = userEvent.setup();
        matches = true;
        renderWithProvider(<Host opener="kept" />);
        await user.click(screen.getByRole("button", { name: "Open chat" }));
        const input = screen.getByRole("textbox", { name: /message input/i });
        setWidth(1180);
        expect(document.activeElement).toBe(input);
      });
    });
  });

  describe("without provider", () => {
    it("throws error when used outside ChatProvider", () => {
      const consoleSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});

      expect(() => {
        render(<ChatPanel />);
      }).toThrow("useChatContext must be used within a ChatProvider");

      consoleSpy.mockRestore();
    });
  });
});
