/** Tables and pictures in assistant replies: how they are parsed and drawn. */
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
  const box = screen.getByRole("region", { name: "Table" });
  expect(box).toHaveClass("overflow-x-auto");
  expect(box).toHaveAttribute("tabindex", "0");
});

it("keeps a date on one line, wraps longer text, and keeps the column alignment", () => {
  render(<ChatMessage message={message} />);
  const { td: Td, th: Th } = mockProps.components as Record<string, React.ElementType>;
  render(
    <table>
      <tbody>
        <tr>
          <Th style={{ textAlign: "right" }}>Price</Th>
          <Td style={{ textAlign: "right" }}>2027-08-20</Td>
          <Td>San Francisco to Berlin</Td>
          <Td>
            <strong>SFO to BER</strong>
          </Td>
        </tr>
      </tbody>
    </table>
  );
  expect(screen.getByRole("cell", { name: "2027-08-20" })).toHaveClass("whitespace-nowrap");
  expect(screen.getByRole("cell", { name: "2027-08-20" })).toHaveStyle({ textAlign: "right" });
  expect(screen.getByText("Price")).toHaveStyle({ textAlign: "right" });
  expect(screen.getByRole("cell", { name: "San Francisco to Berlin" })).not.toHaveClass("whitespace-nowrap");
  expect(screen.getByRole("cell", { name: "SFO to BER" })).not.toHaveClass("whitespace-nowrap");
});

it("shows a picture's description and never loads the picture", () => {
  render(<ChatMessage message={message} />);
  const { img: Img } = mockProps.components as Record<string, React.ElementType>;
  const { container } = render(<Img src="https://tracker.example/p.png?trip=1" alt="Hotel pool" />);
  expect(container).toHaveTextContent("Hotel pool");
  expect(container.innerHTML).not.toContain("tracker.example");
  expect(render(<Img src="https://tracker.example/p.png" alt="" />).container).toHaveTextContent("[picture]");
});
