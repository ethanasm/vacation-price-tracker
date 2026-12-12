import { fireEvent, render, screen } from "@testing-library/react";
import { Segmented } from "@/components/ui/segmented";

const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
];

describe("Segmented", () => {
  it("is a radiogroup named by label with checked state", () => {
    render(<Segmented value="a" onChange={() => {}} options={options} label="Letters" />);
    expect(screen.getByRole("radiogroup", { name: "Letters" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Alpha" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Beta" })).toHaveAttribute("aria-checked", "false");
  });

  it("options are 44px tall and selected one is primary", () => {
    render(<Segmented value="b" onChange={() => {}} options={options} label="Letters" />);
    const beta = screen.getByRole("radio", { name: "Beta" });
    expect(beta).toHaveClass("min-h-11", "bg-[var(--wf-primary)]");
    expect(screen.getByRole("radio", { name: "Alpha" })).toHaveClass("min-h-11");
  });

  it("calls onChange on click", () => {
    const onChange = jest.fn();
    render(<Segmented value="a" onChange={onChange} options={options} label="Letters" />);
    fireEvent.click(screen.getByRole("radio", { name: "Beta" }));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("moves selection with arrow keys, wrapping", () => {
    const onChange = jest.fn();
    render(<Segmented value="b" onChange={onChange} options={options} label="Letters" />);
    fireEvent.keyDown(screen.getByRole("radio", { name: "Beta" }), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("a");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Beta" }), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("a");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Beta" }), { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
