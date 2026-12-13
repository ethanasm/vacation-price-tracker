import { render, screen } from "@testing-library/react";
import { TripRow, TripRowList, type TripSummary } from "@/components/trips/trip-row";

const base: TripSummary = {
  id: "t1",
  name: "Japan",
  origin_airport: "SFO",
  destination_code: "NRT",
  depart_date: "2027-05-04",
  return_date: "2027-05-18",
  is_round_trip: true,
  status: "ACTIVE",
  total_price: 1446,
  updated_at: null,
  purchases: [],
  all_booked: false,
};

test("shows the legs' airports in order when it has legs", () => {
  render(
    <TripRow
      trip={{
        ...base,
        legs: [
          { origin: "SFO", destination: "NRT" },
          { origin: "KIX", destination: "SFO" },
        ],
      }}
      actions={null}
    />,
  );
  expect(screen.getByTestId("trip-row-route")).toHaveTextContent("SFO to NRT to KIX to SFO");
});

test("without legs keeps the origin and destination", () => {
  render(<TripRow trip={base} actions={null} />);
  expect(screen.queryByTestId("trip-row-route")).not.toBeInTheDocument();
  expect(screen.getByRole("img", { name: "round trip" })).toBeInTheDocument();
});

test("the list holds its rows in one rowgroup, so their columns line up", () => {
  render(
    <TripRowList>
      <TripRow trip={base} actions={null} />
      <TripRow trip={{ ...base, id: "t2", name: "Europe" }} actions={null} />
    </TripRowList>,
  );
  const group = screen.getByRole("rowgroup");
  expect(group).toHaveClass("list");
  expect(group.children).toHaveLength(2);
});
