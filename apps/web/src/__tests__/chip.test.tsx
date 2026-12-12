import { render, screen } from "@testing-library/react";
import { Check } from "lucide-react";
import { Chip } from "@/components/ui/chip";

describe("Chip", () => {
  it("renders its words", () => {
    render(<Chip kind="low">Lowest yet</Chip>);
    expect(screen.getByText("Lowest yet")).toBeInTheDocument();
  });

  it.each([
    ["low", ["bg-[var(--wf-go)]", "text-[var(--wf-on-status)]"]],
    ["near", ["text-[var(--wf-go)]", "outline-current"]],
    ["above", ["bg-[var(--wf-hold)]", "text-[var(--wf-on-status)]"]],
    ["learn", ["bg-[var(--wf-soft)]", "text-[var(--wf-ink)]"]],
    ["paused", ["bg-[var(--wf-soft)]", "text-[var(--wf-muted)]"]],
    ["expired", ["text-[var(--wf-hold)]", "outline-current"]],
    ["error", ["bg-[var(--wf-stop)]", "text-[var(--wf-on-status)]"]],
    ["stale", ["text-[var(--wf-hold)]", "outline-current"]],
    ["done", ["text-[var(--wf-go)]", "outline-current"]],
  ] as const)("kind %s has its look", (kind, classes) => {
    render(<Chip kind={kind}>word</Chip>);
    expect(screen.getByText("word")).toHaveClass(...classes);
  });

  it("paused differs from learn", () => {
    render(<><Chip kind="learn">L</Chip><Chip kind="paused">P</Chip></>);
    expect(screen.getByText("L").className).not.toBe(screen.getByText("P").className);
  });

  it("renders an optional decorative icon", () => {
    render(<Chip kind="done" icon={Check}>Bought</Chip>);
    expect(screen.getByText("Bought").querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});
