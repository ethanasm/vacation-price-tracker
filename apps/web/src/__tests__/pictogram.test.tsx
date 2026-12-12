import { render } from "@testing-library/react";
import { Plane } from "lucide-react";
import { Pictogram } from "@/components/ui/pictogram";

describe("Pictogram", () => {
  it("renders a 44px sign tile by default with a decorative icon", () => {
    const { container } = render(<Pictogram icon={Plane} />);
    const tile = container.firstElementChild as HTMLElement;
    expect(tile).toHaveClass("h-11", "w-11", "bg-[var(--wf-sign)]");
    expect(tile.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it.each([
    ["go", "bg-[var(--wf-go)]"],
    ["hold", "bg-[var(--wf-hold)]"],
    ["stop", "bg-[var(--wf-stop)]"],
    ["mute", "bg-[var(--wf-soft)]"],
  ] as const)("tone %s uses its fill", (tone, cls) => {
    const { container } = render(<Pictogram icon={Plane} tone={tone} />);
    expect(container.firstElementChild).toHaveClass(cls);
  });

  it("sm is 36px", () => {
    const { container } = render(<Pictogram icon={Plane} size="sm" />);
    expect(container.firstElementChild).toHaveClass("h-9", "w-9");
  });
});
