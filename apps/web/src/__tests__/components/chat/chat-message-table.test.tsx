/** Tables in assistant replies: the plugin that parses them, and how they are drawn. */
import { render, screen } from "@testing-library/react";
import type { Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatMessage } from "../../../components/chat/chat-message";

let mockProps: Options = {};
jest.mock("react-markdown", () => ({
  __esModule: true,
  default: (props: Options) => {
    mockProps = props;
    return null;
  },
}));

const message = { id: "m1", role: "assistant" as const, content: "| Leg |\n|---|\n| 1 |", createdAt: new Date() };

it("parses tables, and leaves a single ~ as text", () => {
  render(<ChatMessage message={message} />);
  expect(mockProps.children).toBe(message.content);
  expect(mockProps.remarkPlugins).toEqual([[remarkGfm, { singleTilde: false }]]);
});

it("draws a wide table in a box that scrolls", () => {
  render(<ChatMessage message={message} />);
  const { table: Table, th: Th } = mockProps.components as Record<string, React.ElementType>;
  render(
    <Table>
      <thead>
        <tr>
          <Th>Leg</Th>
        </tr>
      </thead>
    </Table>
  );
  expect(screen.getByRole("columnheader", { name: "Leg" })).toBeInTheDocument();
  expect(screen.getByRole("table").parentElement).toHaveClass("overflow-x-auto");
});

it("keeps a date on one line and lets longer text wrap", () => {
  render(<ChatMessage message={message} />);
  const { td: Td } = mockProps.components as Record<string, React.ElementType>;
  render(
    <table>
      <tbody>
        <tr>
          <Td>2027-08-20</Td>
          <Td>San Francisco to Berlin</Td>
          <Td>
            <strong>SFO to BER</strong>
          </Td>
        </tr>
      </tbody>
    </table>
  );
  expect(screen.getByRole("cell", { name: "2027-08-20" })).toHaveClass("whitespace-nowrap");
  expect(screen.getByRole("cell", { name: "San Francisco to Berlin" })).not.toHaveClass("whitespace-nowrap");
  expect(screen.getByRole("cell", { name: "SFO to BER" })).not.toHaveClass("whitespace-nowrap");
});
