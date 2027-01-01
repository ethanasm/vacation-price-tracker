import { CompareGate } from "@/components/compare/compare-gate";

export const metadata = { title: "Nearby dates" };

export default async function NearbyDatesPage({
  params,
}: Readonly<{ params: Promise<{ tripId: string }> }>) {
  const { tripId } = await params;
  return <CompareGate tripId={tripId} />;
}
