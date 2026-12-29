import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { addDays } from "date-fns";
import { useState } from "react";
import { DateRangePicker } from "../components/ui/date-range-picker";

const FROM = new Date(2027, 4, 1);
const TO = addDays(FROM, 359);

function Harness({ depart: d, returns: r }: { depart?: Date; returns?: Date }) {
  const [depart, setDepart] = useState(d);
  const [returns, setReturns] = useState(r);
  return (
    <DateRangePicker
      depart={depart}
      returns={returns}
      onDepartChange={setDepart}
      onReturnChange={setReturns}
      fromDate={FROM}
      toDate={TO}
    />
  );
}

const dialog = () => screen.getByRole("dialog", { name: "Trip dates" });
const day = (name: RegExp) => within(dialog()).getByRole("button", { name });
const field = (name: RegExp) => screen.getByRole("button", { name, hidden: true });

describe("DateRangePicker", () => {
  it("starts empty, takes both dates on one calendar, then closes and says the nights", () => {
    render(<Harness />);
    fireEvent.click(field(/select departure/i));
    expect(within(dialog()).getByText("Pick your departure")).toBeInTheDocument();

    fireEvent.click(day(/May 10th, 2027/));
    expect(within(dialog()).getByText("Pick your return")).toBeInTheDocument();

    fireEvent.click(day(/May 17th, 2027/));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(field(/^Departure Date, May 10th, 2027/)).toBeInTheDocument();
    expect(field(/^Return Date, May 17th, 2027/)).toBeInTheDocument();
    expect(screen.getByText("7 nights")).toBeInTheDocument();
  });

  it("keeps the trip's length when the departure moves past the return", () => {
    render(<Harness depart={new Date(2027, 4, 10)} returns={new Date(2027, 4, 13)} />);
    fireEvent.click(field(/^Departure Date/));
    fireEvent.click(day(/May 20th, 2027/));
    expect(field(/^Return Date, May 23rd, 2027/)).toBeInTheDocument();
    expect(within(dialog()).getByText("Pick your return")).toBeInTheDocument();
  });

  it("reads an earlier day picked as the return as a new departure", () => {
    render(<Harness depart={new Date(2027, 4, 10)} returns={new Date(2027, 4, 13)} />);
    fireEvent.click(field(/^Return Date/));
    fireEvent.click(day(/May 5th, 2027/));
    expect(field(/^Departure Date, May 5th, 2027/)).toBeInTheDocument();
    expect(field(/select return/i)).toBeInTheDocument();
    expect(within(dialog()).getByText("Pick your return")).toBeInTheDocument();
  });

  it("asks for the departure first when Return is opened with no dates", () => {
    render(<Harness />);
    fireEvent.click(field(/select return/i));
    expect(within(dialog()).getByText("Pick your departure")).toBeInTheDocument();
    // Still asking for the departure, so Return again changes nothing.
    fireEvent.click(field(/select return/i));
    expect(within(dialog()).getByText("Pick your departure")).toBeInTheDocument();
    fireEvent.click(field(/select departure/i));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("gives focus back to the date field on Escape and after both dates", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(field(/select departure/i));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(field(/select departure/i)).toHaveFocus());

    await user.click(field(/select departure/i));
    await user.click(day(/May 10th, 2027/));
    await user.click(day(/May 17th, 2027/));
    await waitFor(() => expect(field(/^Departure Date/)).toHaveFocus());
  });

  it("leaves focus on the field clicked outside the calendar", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Harness />
        <input aria-label="Elsewhere" />
      </>
    );
    await user.click(field(/select departure/i));
    const elsewhere = screen.getByLabelText("Elsewhere");
    await user.click(elsewhere);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.type(elsewhere, "x", { skipClick: true });
    expect(elsewhere).toHaveFocus();
    expect(elsewhere).toHaveValue("x");
  });
});
