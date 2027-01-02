import { api } from "@/lib/api";

const EVERY_MS = 2_000;
/** Two minutes: a check still running then lands by itself. */
const MOST = 60;

/** Waits for a manual check to end. "waiting": it is still going, or can't be asked about. */
export async function watchRefresh(
  groupId: string,
): Promise<"done" | "some" | "failed" | "waiting"> {
  for (let asked = 0; asked < MOST; asked += 1) {
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
    try {
      const { data } = await api.trips.getRefreshStatus(groupId);
      const over =
        ["completed", "failed"].includes(data.status) ||
        data.completed + data.failed >= data.total;
      if (!over) continue;
      if (data.failed === 0) return "done";
      return data.completed > 0 ? "some" : "failed";
    } catch {
      return "waiting";
    }
  }
  return "waiting";
}
