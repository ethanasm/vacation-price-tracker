import { render, screen } from "@testing-library/react";
import { Panel } from "@/components/ui/panel";

describe("Panel", () => {
  it("renders a section by default with surface look", () => {
    render(<Panel data-testid="p">Hello</Panel>);
    const el = screen.getByTestId("p");
    expect(el.tagName).toBe("SECTION");
    expect(el).toHaveClass("bg-[var(--wf-surface)]", "p-4");
    expect(el).toHaveTextContent("Hello");
  });

  it("can render as a div and merges className", () => {
    render(<Panel as="div" className="extra" data-testid="p" />);
    const el = screen.getByTestId("p");
    expect(el.tagName).toBe("DIV");
    expect(el).toHaveClass("extra");
  });
});
