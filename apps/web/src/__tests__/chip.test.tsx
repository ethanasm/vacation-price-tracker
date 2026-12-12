import { render, screen } from "@testing-library/react";
import { Check } from "lucide-react";
import { Chip } from "@/components/ui/chip";

describe("Chip", () => {
  it("renders its words", () => {
    render(<Chip kind="low">Lowest yet</Chip>);
    expect(screen.getByText("Lowest yet")).toBeInTheDocument();
  });

  it.each([
    ["low", "bg-[var(--wf-go)]"],
    ["near", "text-[var(--wf-go)]"],
    ["above", "bg-[var(--wf-hold)]"],
    ["learn", "bg-[var(--wf-soft)]"],
    ["paused", "bg-[var(--wf-soft)]"],
    ["expired", "text-[var(--wf-hold)]"],
    ["error", "bg-[var(--wf-stop)]"],
    ["stale", "text-[var(--wf-hold)]"],
    ["done", "text-[var(--wf-go)]"],
  ] as const)("kind %s has its look", (kind, cls) => {
    render(<Chip kind={kind}>word</Chip>);
    expect(screen.getByText("word")).toHaveClass(cls);
  });

  it("renders an optional decorative icon", () => {
    render(<Chip kind="done" icon={Check}>Bought</Chip>);
    expect(screen.getByText("Bought").querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});
