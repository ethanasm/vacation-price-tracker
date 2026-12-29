/** The fare switches in Flight Preferences. Web twin: FARE_SETTINGS in apps/web/src/components/trip-form/constants.ts. */
export const FARE_SETTINGS = {
  basic: {
    id: "include-basic-fares",
    title: "Include basic fares",
    hint: "Cheaper, but choosing a seat costs extra or isn't offered. Applies to every cabin.",
  },
  agencies: {
    id: "include-agency-fares",
    title: "Include travel agencies",
    hint: "Sometimes cheaper than the airline, but seat and change rules are often not listed.",
  },
} as const;
