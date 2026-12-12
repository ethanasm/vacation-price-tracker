import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderHook } from "@testing-library/react";
import {
  ChatToggle,
  useChatExpanded,
  FloatingChatToggle,
} from "../../../components/dashboard/chat-toggle";

// Mock sessionStorage (the hook's store) and localStorage (its old store)
let mockStore: Record<string, string> = {};
const mockSessionStorage = {
  getItem: jest.fn((key: string) => mockStore[key] ?? null),
  setItem: jest.fn((key: string, value: string) => {
    mockStore[key] = value;
  }),
  clear: () => {
    mockStore = {};
  },
  reset: () => {
    mockStore = {};
    mockSessionStorage.getItem.mockClear();
    mockSessionStorage.setItem.mockClear();
  },
};

Object.defineProperty(window, "sessionStorage", {
  value: mockSessionStorage,
});

const legacyLocalStorage = {
  getItem: jest.fn(() => "true"),
  setItem: jest.fn(),
};
Object.defineProperty(window, "localStorage", {
  value: legacyLocalStorage,
});

describe("ChatToggle", () => {
  it("renders expanded state", () => {
    const onToggle = jest.fn();
    render(<ChatToggle isExpanded={true} onToggle={onToggle} />);

    const button = screen.getByRole("button", { name: "Hide chat" });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveClass("max-[1099px]:!hidden");
  });

  it("renders collapsed state", () => {
    const onToggle = jest.fn();
    render(<ChatToggle isExpanded={false} onToggle={onToggle} />);

    const button = screen.getByRole("button", { name: "Show chat" });
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("calls onToggle with opposite state when clicked", async () => {
    const user = userEvent.setup();
    const onToggle = jest.fn();
    render(<ChatToggle isExpanded={true} onToggle={onToggle} />);

    await user.click(screen.getByRole("button"));

    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("applies custom className", () => {
    const onToggle = jest.fn();
    render(
      <ChatToggle isExpanded={true} onToggle={onToggle} className="custom-class" />
    );

    const button = screen.getByRole("button");
    expect(button).toHaveClass("custom-class");
  });
});

describe("useChatExpanded", () => {
  beforeEach(() => {
    mockSessionStorage.reset();
  });

  it("defaults to collapsed for a new visit", async () => {
    const { result } = renderHook(() => useChatExpanded());

    await act(async () => {});

    expect(result.current.isExpanded).toBe(false);
  });

  it("ignores the expanded state the old localStorage key pinned open", async () => {
    const { result } = renderHook(() => useChatExpanded());

    await act(async () => {});

    expect(legacyLocalStorage.getItem).not.toHaveBeenCalled();
    expect(result.current.isExpanded).toBe(false);
  });

  it("falls back to the default when storage throws", async () => {
    mockSessionStorage.getItem.mockImplementationOnce(() => {
      throw new Error("SecurityError");
    });
    mockSessionStorage.setItem.mockImplementationOnce(() => {
      throw new Error("SecurityError");
    });

    const { result } = renderHook(() => useChatExpanded());

    await act(async () => {});

    expect(result.current.isExpanded).toBe(false);
    expect(result.current.isHydrated).toBe(true);
  });

  it("initializes with default value when sessionStorage is empty", () => {
    const { result } = renderHook(() => useChatExpanded(true));

    expect(result.current.isExpanded).toBe(true);
  });

  it("loads state from sessionStorage on mount", async () => {
    mockStore["vacation-tracker-chat-expanded"] = "false";

    const { result } = renderHook(() => useChatExpanded(true));

    // Wait for useEffect to run
    await act(async () => {});

    expect(mockSessionStorage.getItem).toHaveBeenCalledWith(
      "vacation-tracker-chat-expanded"
    );
    expect(result.current.isExpanded).toBe(false);
  });

  it("persists state to sessionStorage when changed", async () => {
    const { result } = renderHook(() => useChatExpanded(true));

    // Wait for hydration
    await act(async () => {});

    // Toggle state
    act(() => {
      result.current.toggle();
    });

    expect(mockSessionStorage.setItem).toHaveBeenCalledWith(
      "vacation-tracker-chat-expanded",
      "false"
    );
  });

  it("toggle toggles the state", async () => {
    const { result } = renderHook(() => useChatExpanded(true));

    // Wait for hydration
    await act(async () => {});

    expect(result.current.isExpanded).toBe(true);

    act(() => {
      result.current.toggle();
    });

    expect(result.current.isExpanded).toBe(false);

    act(() => {
      result.current.toggle();
    });

    expect(result.current.isExpanded).toBe(true);
  });

  it("setExpanded sets specific value", async () => {
    const { result } = renderHook(() => useChatExpanded(true));

    // Wait for hydration
    await act(async () => {});

    act(() => {
      result.current.setExpanded(false);
    });

    expect(result.current.isExpanded).toBe(false);

    act(() => {
      result.current.setExpanded(true);
    });

    expect(result.current.isExpanded).toBe(true);
  });

  it("isHydrated becomes true after initial load", async () => {
    const { result } = renderHook(() => useChatExpanded(true));

    // Wait for useEffect
    await act(async () => {});

    expect(result.current.isHydrated).toBe(true);
  });
});

describe("FloatingChatToggle", () => {
  it("returns null when expanded", () => {
    const onToggle = jest.fn();
    const { container } = render(
      <FloatingChatToggle isExpanded={true} onToggle={onToggle} />
    );

    expect(container.firstChild).toBeNull();
  });

  it("renders button when collapsed", () => {
    const onToggle = jest.fn();
    render(<FloatingChatToggle isExpanded={false} onToggle={onToggle} />);

    // A labelled button, not a bare icon, and only below 1100.
    const button = screen.getByRole("button", { name: "Chat" });
    expect(button).toHaveClass("min-[1100px]:!hidden");
  });

  it("calls onToggle with true when clicked", async () => {
    const user = userEvent.setup();
    const onToggle = jest.fn();
    render(<FloatingChatToggle isExpanded={false} onToggle={onToggle} />);

    await user.click(screen.getByRole("button"));

    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it("shows unread count when greater than 0", () => {
    const onToggle = jest.fn();
    render(
      <FloatingChatToggle isExpanded={false} onToggle={onToggle} unreadCount={5} />
    );

    expect(screen.getByText("5")).toBeInTheDocument();
  });

  it("shows 9+ when unread count exceeds 9", () => {
    const onToggle = jest.fn();
    render(
      <FloatingChatToggle isExpanded={false} onToggle={onToggle} unreadCount={15} />
    );

    expect(screen.getByText("9+")).toBeInTheDocument();
  });

  it("does not show badge when unread count is 0", () => {
    const onToggle = jest.fn();
    render(
      <FloatingChatToggle isExpanded={false} onToggle={onToggle} unreadCount={0} />
    );

    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });
});
