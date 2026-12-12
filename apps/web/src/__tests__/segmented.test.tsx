import * as React from "react";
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

  it("keeps the first option tabbable when value matches nothing", () => {
    render(<Segmented value={"zzz" as string} onChange={() => {}} options={options} label="Letters" />);
    expect(screen.getByRole("radio", { name: "Alpha" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "Beta" })).toHaveAttribute("tabindex", "-1");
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

  it("advances twice through 3 options with focus following, plus Home/End", () => {
    const three = [...options, { value: "c", label: "Gamma" }];
    function Harness() {
      const [v, setV] = React.useState("a");
      return <Segmented value={v} onChange={setV} options={three} label="Letters" />;
    }
    render(<Harness />);
    const radio = (n: string) => screen.getByRole("radio", { name: n });
    radio("Alpha").focus();
    fireEvent.keyDown(radio("Alpha"), { key: "ArrowRight" });
    expect(radio("Beta")).toHaveFocus();
    expect(radio("Beta")).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(radio("Beta"), { key: "ArrowRight" });
    expect(radio("Gamma")).toHaveFocus();
    expect(radio("Gamma")).toHaveAttribute("aria-checked", "true");
    expect(radio("Gamma")).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(radio("Gamma"), { key: "Home" });
    expect(radio("Alpha")).toHaveFocus();
    fireEvent.keyDown(radio("Alpha"), { key: "End" });
    expect(radio("Gamma")).toHaveFocus();
  });
});

describe("Segmented options", () => {
  const three = [
    { value: "a", label: "Alpha" },
    { value: "b", label: "Beta" },
    { value: "c", label: "Gamma" },
  ];
  const radio = (name: string) => screen.getByRole("radio", { name });

  it("manual activation: arrows move focus only, Enter or click commits", () => {
    const onChange = jest.fn();
    render(<Segmented value="a" onChange={onChange} options={three} label="Letters" activation="manual" />);
    fireEvent.keyDown(radio("Alpha"), { key: "ArrowRight" });
    fireEvent.keyDown(radio("Beta"), { key: "ArrowRight" });
    expect(radio("Gamma")).toHaveFocus();
    expect(radio("Gamma")).toHaveAttribute("tabindex", "0");
    expect(radio("Alpha")).toHaveAttribute("aria-checked", "true");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(radio("Gamma"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("c");
  });

  it("disabled: ignores clicks and keys but stays focusable", () => {
    const onChange = jest.fn();
    render(<Segmented value="a" onChange={onChange} options={three} label="Letters" disabled />);
    expect(screen.getByRole("radiogroup")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(radio("Beta"));
    fireEvent.keyDown(radio("Alpha"), { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
    expect(radio("Alpha")).not.toBeDisabled();
    expect(radio("Alpha")).toHaveAttribute("aria-disabled", "true");
  });
});
