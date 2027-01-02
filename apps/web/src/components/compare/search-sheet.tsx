"use client";

import { ArrowRight } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { AirportAutocomplete } from "@/components/trip-form/airport-autocomplete";
import { FARE_SETTINGS } from "@/components/trip-form/constants";
import { Sheet } from "@/components/trip-detail/sheets";
import { api } from "@/lib/api";
import {
  allowanceText,
  type Comparison,
  type ComparisonCost,
  type ComparisonSearch,
  costText,
  draftOf,
  emptyDraft,
  type HotelChoice,
  keepsText,
  keptFrom,
  moveRoute,
  type NearbyStart,
  onlyAirlines,
  partyText,
  prefsText,
  readDraft,
  type SearchDraft,
  switchDates,
  trackedText,
  windowProblem,
} from "@/lib/compare";
import { daySpan } from "@/lib/trip-board";
import { placeForAirport } from "@/lib/trip-suggestions";
import { problemText } from "./use-comparison";
import styles from "./compare.module.css";

const COST_DELAY_MS = 250;

/** Today where the user is. */
export function localToday(): string {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

type Wanted = { search: ComparisonSearch } | { problem: string };

/** What starting `wanted` would use. Asks again when the search changes. */
function useCost(wanted: Wanted) {
  const key = "search" in wanted ? JSON.stringify(wanted.search) : null;
  const [answer, setAnswer] = useState<{
    key: string;
    cost: ComparisonCost | null;
    failed: string | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again after a failure
  useEffect(() => {
    if (key === null) return;
    let stopped = false;
    const settle = (cost: ComparisonCost | null, failed: string | null) => {
      if (!stopped) setAnswer({ key, cost, failed });
    };
    const timer = setTimeout(() => {
      api.comparisons.cost(JSON.parse(key) as ComparisonSearch).then(
        (cost) => settle(cost, null),
        (error) => settle(null, problemText(error)),
      );
    }, COST_DELAY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [key, attempt]);
  const current = answer && answer.key === key ? answer : null;
  return {
    cost: current?.cost ?? null,
    failed: current?.failed ?? null,
    retry: () => {
      setAnswer(null);
      setAttempt((count) => count + 1);
    },
  };
}

/** The box that says what starting would use, and the button that starts it. */
export function StartBox({
  wanted,
  runLabel,
  onStarted,
}: Readonly<{
  wanted: Wanted;
  runLabel: string;
  onStarted: (comparison: Comparison) => void;
}>) {
  const { cost, failed, retry } = useCost(wanted);
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const problem = "problem" in wanted ? wanted.problem : null;
  const wrong = problem ?? failed ?? cost?.blocked ?? null;
  const allowance = allowanceText(cost?.comparisons);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (!("search" in wanted) || !cost || cost.blocked || starting) return;
    setStarting(true);
    setRefused(null);
    try {
      // What was said to be free is opened, never started: it may have stopped being free meanwhile.
      onStarted(
        await (cost.repeat
          ? api.comparisons.get(cost.repeat)
          : api.comparisons.start(wanted.search)),
      );
    } catch (error) {
      setRefused(problemText(error));
      setStarting(false);
      if (cost.repeat) retry();
    }
  };
  return (
    <form onSubmit={start} noValidate>
      <div className={styles.info} role="status" data-testid="compare-cost">
        {wrong ? (
          <b className={styles.warm}>{wrong}</b>
        ) : (
          <b>{cost ? costText(cost) : "Checking what this uses…"}</b>
        )}
        {!problem && wrong && (
          <button type="button" className={styles.link} onClick={retry}>
            {failed ? "Try again" : "Check again"}
          </button>
        )}
        {!problem && allowance && <small>{allowance}</small>}
      </div>
      {refused && (
        <p className={styles.refused} role="alert">
          {refused}
        </p>
      )}
      <button
        type="submit"
        className={`${styles.yellow} ${styles.fill}`}
        disabled={!cost || wrong !== null || starting}
      >
        {starting
          ? "Starting…"
          : cost?.repeat
            ? "View recent results"
            : runLabel}
      </button>
    </form>
  );
}

export function Field({
  label,
  children,
}: Readonly<{ label: string; children: (id: string) => ReactNode }>) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

export function Choice({
  label,
  value,
  options,
  onChange,
}: Readonly<{
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
}>) {
  return (
    <Field label={label}>
      {(id) => (
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export const CABINS = [
  ["economy", "Economy"],
  ["premium_economy", "Premium economy"],
  ["business", "Business"],
  ["first", "First"],
] as const;
const STOPS = [
  ["any", "Any stops"],
  ["nonstop", "Nonstop only"],
] as const;

/** The Best Week Finder's search. It says what starting would use before anything is spent. */
export function SearchSheet({
  before,
  opener,
  onStarted,
  onClose,
}: Readonly<{
  /** The search on the page, to start from. */
  before: ComparisonSearch | null;
  opener: string;
  onStarted: (comparison: Comparison) => void;
  onClose: () => void;
}>) {
  const today = localToday();
  const [draft, setDraft] = useState<SearchDraft>(() =>
    before ? draftOf(before, today) : emptyDraft(today),
  );
  const set = (change: Partial<SearchDraft>) =>
    setDraft((now) => ({ ...now, ...change }));
  const move = (change: { origin?: string; destination?: string }) =>
    setDraft((now) => moveRoute(now, change, placeForAirport));
  const wanted = readDraft(draft, before, today);
  const kept = keptFrom(before, draft);
  const cabin = CABINS.find(([key]) => key === draft.cabin)?.[1] ?? draft.cabin;
  const text = (
    label: string,
    key: "first" | "last" | "nights" | "adults" | "rooms" | "city",
    kind: "date" | "number" | "text",
    range: { min?: number | string; max?: number } = {},
  ) => (
    <Field label={label}>
      {(id) => (
        <input
          id={id}
          type={kind}
          value={draft[key]}
          {...range}
          onChange={(event) => set({ [key]: event.target.value })}
        />
      )}
    </Field>
  );

  return (
    <Sheet
      title={before ? "Edit search" : "Find your best week"}
      opener={opener}
      onClose={onClose}
    >
      <div className={styles.form}>
        <div className={styles.pair}>
          <Field label="From">
            {(id) => (
              <AirportAutocomplete
                id={id}
                value={draft.origin}
                onChange={(origin) => move({ origin })}
                searchLocations={api.locations.search}
                placeholder="City or airport"
              />
            )}
          </Field>
          <Field label="To">
            {(id) => (
              <AirportAutocomplete
                id={id}
                icon="arrival"
                value={draft.destination}
                onChange={(destination) => move({ destination })}
                searchLocations={api.locations.search}
                placeholder="City or airport"
              />
            )}
          </Field>
        </div>
        <fieldset className={styles.switch}>
          <legend className="sr-only">Dates</legend>
          {[true, false].map((exact) => (
            <button
              key={String(exact)}
              type="button"
              aria-pressed={draft.exact === exact}
              onClick={() => setDraft((now) => switchDates(now, exact))}
            >
              {exact ? "Exact dates" : "Flexible window"}
            </button>
          ))}
        </fieldset>
        <div className={styles.pair}>
          {text(draft.exact ? "Depart" : "First departure", "first", "date", {
            min: today,
          })}
          {text(draft.exact ? "Return" : "Last departure", "last", "date", {
            min: today,
          })}
        </div>
        <div className={styles.pair}>
          {!draft.exact &&
            text("Nights away", "nights", "number", { min: 3, max: 14 })}
          {text("Adults", "adults", "number", { min: 1, max: 9 })}
        </div>
        <Choice
          label="Hotel"
          value={draft.hotel}
          options={[
            ...(kept.hotel ? [["named", kept.hotel] as const] : []),
            ["sample", "Sample up to 3 hotels"] as const,
            ["off", "Flights only"] as const,
          ]}
          onChange={(hotel) => set({ hotel: hotel as HotelChoice })}
        />
        {draft.hotel !== "off" && (
          <div className={styles.pair}>
            {draft.hotel === "sample" && text("Hotel city", "city", "text")}
            {text("Rooms", "rooms", "number", { min: 1, max: 9 })}
          </div>
        )}
        {draft.hotel === "sample" && kept.stars !== null && (
          <Choice
            label="Hotel stars"
            value={draft.stars === null ? "any" : "kept"}
            options={[
              ["kept", `${kept.stars}★ or higher`],
              ["any", "Any stars"],
            ]}
            onChange={(stars) =>
              set({ stars: stars === "kept" ? kept.stars : null })
            }
          />
        )}
        <details className={styles.prefs}>
          <summary>
            Flight preferences · {prefsText(cabin, draft.airlines)}
          </summary>
          {kept.airlines.length > 0 && (
            <Choice
              label="Airlines"
              value={draft.airlines.length > 0 ? "kept" : "any"}
              options={[
                ["kept", onlyAirlines(kept.airlines)],
                ["any", "Any airline"],
              ]}
              onChange={(airlines) =>
                set({ airlines: airlines === "kept" ? kept.airlines : [] })
              }
            />
          )}
          <div className={styles.pair}>
            <Choice
              label="Cabin"
              value={draft.cabin}
              options={CABINS}
              onChange={(value) => set({ cabin: value })}
            />
            <Choice
              label="Stops"
              value={draft.stops}
              options={STOPS}
              onChange={(stops) => set({ stops })}
            />
          </div>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={draft.basicFares}
              onChange={(event) => set({ basicFares: event.target.checked })}
            />
            {FARE_SETTINGS.basic.title}
          </label>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={draft.agencyFares}
              onChange={(event) => set({ agencyFares: event.target.checked })}
            />
            {FARE_SETTINGS.agencies.title}
          </label>
        </details>
      </div>
      <StartBox
        wanted={wanted}
        runLabel={draft.exact ? "Check these dates" : "Compare dates"}
        onStarted={onStarted}
      />
    </Sheet>
  );
}

/** "Compare nearby dates" on a trip: what stays, which days to look at, and what it uses. */
export function NearbySheet({
  start,
  last,
  opener,
  onStarted,
  onClose,
}: Readonly<{
  start: NearbyStart;
  /** The days looked at last time, to start from. */
  last: ComparisonSearch | null;
  opener: string;
  onStarted: (comparison: Comparison) => void;
  onClose: () => void;
}>) {
  const today = localToday();
  const { search, tracked } = start;
  const [days, setDays] = useState({
    first: (last ?? search).first_day,
    last: (last ?? search).last_day,
  });
  const problem = windowProblem(days.first, days.last, search.nights, today);
  const wanted: Wanted = problem
    ? { problem }
    : { search: { ...search, first_day: days.first, last_day: days.last } };
  const facts = [
    daySpan(start.depart, start.back),
    trackedText(tracked, new Date()),
    partyText(search.adults),
  ];
  return (
    <Sheet title="Compare nearby dates" opener={opener} onClose={onClose}>
      <div className={styles.intro}>
        <strong>
          {placeForAirport(search.origin) ?? search.origin}{" "}
          <ArrowRight size={17} aria-label="to" />{" "}
          {placeForAirport(search.destination) ?? search.destination}
        </strong>
        <small>{facts.filter(Boolean).join(" · ")}</small>
      </div>
      <p className={styles.keeps}>{keepsText(search)}</p>
      <div className={`${styles.form} ${styles.pair}`}>
        <Field label="First departure">
          {(id) => (
            <input
              id={id}
              type="date"
              min={today}
              value={days.first}
              onChange={(event) =>
                setDays({ ...days, first: event.target.value })
              }
            />
          )}
        </Field>
        <Field label="Last departure">
          {(id) => (
            <input
              id={id}
              type="date"
              min={today}
              value={days.last}
              onChange={(event) =>
                setDays({ ...days, last: event.target.value })
              }
            />
          )}
        </Field>
      </div>
      <StartBox
        wanted={wanted}
        runLabel="Compare dates"
        onStarted={onStarted}
      />
    </Sheet>
  );
}
