import { render, screen } from "@testing-library/react";
import { Plane } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";

describe("EmptyState", () => {
  it("renders pictogram, title, body and action", () => {
    const { container } = render(
      <EmptyState icon={Plane} title="No trips" body="Add one to start" action={<button type="button">Add</button>} />,
    );
    expect(screen.getByRole("heading", { name: "No trips" })).toBeInTheDocument();
    expect(screen.getByText("Add one to start")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
    expect(container.querySelector(".bg-\\[var\\(--wf-sign\\)\\]")).not.toBeNull();
  });

  it("omits title and action when not given, honours tone", () => {
    const { container } = render(<EmptyState icon={Plane} tone="stop" body="Oops" />);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText("Oops")).toBeInTheDocument();
    expect(container.querySelector(".bg-\\[var\\(--wf-stop\\)\\]")).not.toBeNull();
  });
});
