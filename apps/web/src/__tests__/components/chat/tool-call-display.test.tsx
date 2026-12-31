import { render, screen } from "@testing-library/react";
import { ToolCallDisplay, ToolCallList } from "../../../components/chat/tool-call-display";
import type { ToolCall, ToolResult } from "../../../lib/chat-types";

const call = (id: string, name: string): ToolCall => ({ id, name, arguments: { trip_id: "2bd80c63" } });
const result = (toolCallId: string, isError = false): ToolResult => ({
  toolCallId,
  name: "list_trips",
  result: { trips: [{ id: "2bd80c63" }] },
  isError,
});

describe("ToolCallDisplay", () => {
  it("says what is happening in plain words", () => {
    render(<ToolCallDisplay toolCall={call("1", "list_trips")} className="custom-class" />);
    expect(screen.getByText("Looking at your trips").parentElement).toHaveClass("custom-class", "border-2");
  });

  it("never shows a tool's raw name, arguments or result", () => {
    const { container } = render(
      <ToolCallDisplay toolCall={call("1", "brand_new_tool")} result={result("1")} />
    );
    expect(container).toHaveTextContent(/^Working on it$/);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows whether the step is running, done or failed", () => {
    const { rerender } = render(<ToolCallDisplay toolCall={call("1", "list_trips")} isExecuting />);
    expect(screen.getByLabelText("In progress")).toBeInTheDocument();
    rerender(<ToolCallDisplay toolCall={call("1", "list_trips")} result={result("1")} />);
    expect(screen.getByLabelText("Done")).toBeInTheDocument();
    rerender(<ToolCallDisplay toolCall={call("1", "list_trips")} result={result("1", true)} />);
    expect(screen.getByLabelText("Didn't work")).toBeInTheDocument();
  });

  it("says when prices are still on their way", () => {
    render(<ToolCallDisplay toolCall={call("1", "refresh_trip_prices")} result={result("1")} isPendingUpdate />);
    expect(screen.getByText("Checking prices")).toBeInTheDocument();
    expect(screen.getByText("Fetching prices")).toBeInTheDocument();
    expect(screen.queryByLabelText("Done")).not.toBeInTheDocument();
  });
});

describe("ToolCallList", () => {
  it("shows nothing without tool calls", () => {
    const { container } = render(<ToolCallList toolCalls={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows one line per kind of step", () => {
    const { container } = render(
      <ToolCallList
        toolCalls={[call("1", "list_trips"), call("2", "get_trip_details"), call("3", "get_trip_details")]}
        className="custom-list-class"
      />
    );
    expect(container.firstChild).toHaveClass("custom-list-class");
    expect(container.firstChild?.childNodes).toHaveLength(2);
    expect(screen.getByText("Looking at trip details")).toBeInTheDocument();
  });

  it("keeps a repeated step's line busy until every call is done", () => {
    const toolCalls = [call("1", "get_trip_details"), call("2", "get_trip_details")];
    const { rerender } = render(<ToolCallList toolCalls={toolCalls} results={[result("2")]} />);
    expect(screen.queryByLabelText("Done")).not.toBeInTheDocument();
    rerender(<ToolCallList toolCalls={toolCalls} executingIds={new Set(["1"])} results={[result("2")]} />);
    expect(screen.getByLabelText("In progress")).toBeInTheDocument();
    rerender(<ToolCallList toolCalls={toolCalls} results={[result("1"), result("2")]} />);
    expect(screen.getByLabelText("Done")).toBeInTheDocument();
  });

  it("shows the last try when an earlier one failed", () => {
    const toolCalls = [call("1", "search_hotels"), call("2", "search_hotels")];
    render(<ToolCallList toolCalls={toolCalls} results={[result("1", true), result("2")]} />);
    expect(screen.getByLabelText("Done")).toBeInTheDocument();
    expect(screen.queryByLabelText("Didn't work")).not.toBeInTheDocument();
  });
});
