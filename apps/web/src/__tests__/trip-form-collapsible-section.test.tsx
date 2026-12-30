import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CollapsibleSection } from "../components/trip-form/collapsible-section";

jest.mock("../components/trip-form/collapsible-section.module.css", () => new Proxy({}, {
  get: (_target, prop) => prop,
}));

describe("CollapsibleSection", () => {
  it("renders title, badge, and content", () => {
    render(
      <CollapsibleSection
        title="Flight Preferences"
        badge="Optional"
        isOpen
        onToggle={jest.fn()}
      >
        <div>Section Body</div>
      </CollapsibleSection>
    );

    expect(screen.getByText("Flight Preferences")).toBeInTheDocument();
    expect(screen.getByText("Optional")).toBeInTheDocument();
    expect(screen.getByText("Section Body")).toBeInTheDocument();
  });

  it("is a native button, so click and Enter both toggle", async () => {
    const onToggle = jest.fn();
    const user = userEvent.setup();

    render(
      <CollapsibleSection
        title="Details"
        isOpen={false}
        onToggle={onToggle}
      >
        <div>Content</div>
      </CollapsibleSection>
    );

    const header = screen.getByRole("button", { name: "Details" });
    expect(header.tagName).toBe("BUTTON");
    expect(header).toHaveAttribute("type", "button");
    await user.click(header);
    header.focus();
    await user.keyboard("{Enter}");

    expect(onToggle).toHaveBeenCalledTimes(2);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(header).toHaveAttribute("aria-controls", screen.getByText("Content").parentElement?.id);
  });

  it("says what it holds while closed", () => {
    const section = (isOpen: boolean) => (
      <CollapsibleSection title="Details" summary="Economy · any stops" isOpen={isOpen} onToggle={jest.fn()}>
        <div>Content</div>
      </CollapsibleSection>
    );
    const { rerender } = render(section(false));
    expect(screen.getByRole("button", { name: "Details" })).toHaveAccessibleDescription("Economy · any stops");
    rerender(section(true));
    expect(screen.queryByText("Economy · any stops")).not.toBeInTheDocument();
  });
});
