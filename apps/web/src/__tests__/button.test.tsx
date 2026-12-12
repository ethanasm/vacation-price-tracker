import { render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/button";

describe("Button", () => {
  it("default is primary and 44px tall", () => {
    render(<Button>Go</Button>);
    expect(screen.getByRole("button", { name: "Go" })).toHaveClass(
      "min-h-11",
      "bg-[var(--wf-primary)]",
      "text-[var(--wf-on-primary)]",
    );
  });

  it.each([
    ["outline", "border-[var(--wf-ink)]"],
    ["secondary", "border-[var(--wf-ink)]"],
    ["ghost", "border-transparent"],
    ["destructive", "text-[var(--wf-stop)]"],
    ["destructive-solid", "bg-[var(--wf-stop)]"],
    ["link", "underline-offset-4"],
  ] as const)("variant %s", (variant, cls) => {
    render(<Button variant={variant}>x</Button>);
    expect(screen.getByRole("button")).toHaveClass(cls);
  });

  it.each(["default", "sm", "lg", "icon", "icon-sm"] as const)("size %s reaches 44px", (size) => {
    render(<Button size={size}>x</Button>);
    expect(screen.getByRole("button")).toHaveClass("min-h-11");
  });

  it("icon sizes are at least 44 wide", () => {
    render(<Button size="icon-sm">x</Button>);
    expect(screen.getByRole("button")).toHaveClass("min-w-11");
  });

  it("supports asChild", () => {
    render(<Button asChild><a href="/x">Open trip</a></Button>);
    expect(screen.getByRole("link", { name: "Open trip" })).toHaveClass("min-h-11");
  });
});
