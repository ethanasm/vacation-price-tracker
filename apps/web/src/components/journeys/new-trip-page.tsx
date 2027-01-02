"use client";

import { BedDouble, Plane, Plus, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { AirportAutocomplete } from "@/components/trip-form/airport-autocomplete";
import { FARE_SETTINGS } from "@/components/trip-form/constants";
import {
  CABINS,
  Choice,
  Field,
  localToday,
  StartBox,
} from "@/components/compare/search-sheet";
import compare from "@/components/compare/compare.module.css";
import { problemText } from "@/components/compare/use-comparison";
import { BoardPage } from "@/components/trip-detail/board-page";
import { Sheet } from "@/components/trip-detail/sheets";
import shared from "@/components/trip-detail/trip-detail.module.css";
import { useAuth } from "@/context/AuthContext";
import { useFeatures } from "@/context/FeaturesContext";
import { AIRLINE_NAMES } from "@/lib/airlines";
import { api, ApiError } from "@/lib/api";
import { addDays, HORIZON_DAYS, onlyAirlines, readDraft } from "@/lib/compare";
import {
  addFlight,
  asksStay,
  editFlight,
  editTrip,
  emptyTrip,
  fareSummary,
  formOf,
  isStarted,
  MAX_FLIGHTS,
  moveDeparture,
  type NewTrip,
  recap,
  removeFlight,
  switchKind,
  TRIP_KINDS,
  type TripDraft,
  tripName,
  tripPayload,
  tripProblem,
  windowSearch,
} from "@/lib/new-trip";
import { PINPOINTS_URL } from "@/lib/pinpoints";
import { errorMessage, logClientEvent } from "@/lib/telemetry";
import {
  type Arrival,
  saveForm,
  savedForm,
  inTheWay,
} from "@/lib/trip-form-store";
import { placeForAirport } from "@/lib/trip-suggestions";
import { keepWayBack, passWayBack } from "@/lib/way-back";
import styles from "./journeys.module.css";
import { PinpointsEnded } from "./pinpoints-trip";

const AIRLINES = Object.entries(AIRLINE_NAMES).sort(([, a], [, b]) =>
  a.localeCompare(b),
);
const STARS = [
  ["", "Any stars"],
  ["3", "3★ or higher"],
  ["4", "4★ or higher"],
  ["5", "5★"],
] as const;
const STOPS = [
  ["any", "Any stops"],
  ["1-stop", "Up to 1 stop"],
  ["nonstop", "Nonstop"],
] as const;

/** What the page opened with. */
interface Opened {
  form: NewTrip;
  draft: TripDraft | null;
  /** The review this form was for, when that has ended: checked again, it keeps its picks. */
  ended?: string | null;
  /** It began as a Pinpoints route, whose half hour is running. */
  arrival?: Arrival | null;
}

type Start =
  | { kind: "loading" }
  | { kind: "failed"; why: string }
  | { kind: "over"; arrival: Arrival }
  /** There is a trip left unfinished: continue it, or start another. */
  | { kind: "ask"; draft: TripDraft | null; form: NewTrip | null }
  | ({ kind: "open" } & Opened);

/**
 * The form of a trip. It is kept in this browser as it is typed, so leaving, reloading or a
 * failed check loses nothing. `mode` is how it was asked for: "new", the form left here, or
 * the draft being reviewed.
 */
export function NewTripPage({
  mode,
}: Readonly<{ mode: "new" | "continue" | "draft" }>) {
  const { user } = useAuth();
  const [start, setStart] = useState<Start>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const userId = user?.id;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` loads again after a failure
  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    const settle = (next: Start) => !stopped && setStart(next);
    setStart({ kind: "loading" });
    void (async () => {
      const today = localToday();
      let kept = savedForm(userId, today);
      if (kept?.arrival && Date.now() >= kept.arrival.until) {
        saveForm(userId, null);
        if (mode === "continue") {
          settle({ kind: "over", arrival: kept.arrival });
          return;
        }
        kept = null;
      }
      try {
        const draft = await api.drafts.current();
        if (mode === "new" && (inTheWay(kept) || draft)) {
          settle({ kind: "ask", draft, form: inTheWay(kept) ? kept.form : null });
          return;
        }
        const edits = kept !== null && kept.draftId === (draft?.trip_id ?? null);
        if (!draft || (kept && !edits && mode === "continue")) {
          settle({
            kind: "open",
            form: kept?.form ?? emptyTrip(today),
            draft: null,
            ended: kept?.draftId,
            arrival: kept?.arrival,
          });
          return;
        }
        const { trip } = (await api.trips.getDetails(draft.trip_id)).data;
        settle({
          kind: "open",
          form: kept && edits ? kept.form : formOf(trip, today, placeForAirport, draft.name),
          draft,
        });
      } catch (error) {
        // A form kept here doesn't need the server to be filled in.
        if (kept && mode === "continue" && !kept.draftId)
          settle({ kind: "open", form: kept.form, draft: null, arrival: kept.arrival });
        else settle({ kind: "failed", why: problemText(error) });
      }
    })();
    return () => {
      stopped = true;
    };
  }, [userId, mode, attempt]);

  let body: ReactNode = <p className={compare.hint}>Loading your trip…</p>;
  if (start.kind === "failed")
    body = (
      <div className={shared.notice} role="alert">
        <span>{start.why}</span>
        <button
          type="button"
          className={shared.noticeButton}
          onClick={() => setAttempt(attempt + 1)}
        >
          Try again
        </button>
      </div>
    );
  else if (start.kind === "over")
    body = <Over arrival={start.arrival} />;
  else if (start.kind === "ask" && userId)
    body = (
      <ContinueAsk
        userId={userId}
        draft={start.draft}
        form={start.form}
        onNew={() =>
          setStart({
            kind: "open",
            form: emptyTrip(localToday()),
            draft: null,
          })
        }
      />
    );
  else if (start.kind === "open" && userId)
    return <Builder key={attempt} userId={userId} opened={start} />;
  return (
    <BoardPage testId="new-trip" chatKey="vacation-tracker-new-chat-expanded">
      {start.kind !== "over" && (
        <div className={shared.title}>
          <h1 className={shared.name}>New trip</h1>
        </div>
      )}
      {body}
    </BoardPage>
  );
}

/** The half hour of a Pinpoints route is over, or its trip was confirmed already. */
function Over({ arrival }: Readonly<{ arrival: Arrival }>) {
  const router = useRouter();
  return (
    <PinpointsEnded
      ended={{ ended: true, back: arrival.back || PINPOINTS_URL }}
      signedIn
      onward={() => router.push("/trips")}
    />
  );
}

/** "Continue your draft?" One trip is filled in or reviewed at a time. */
function ContinueAsk({
  userId,
  draft,
  form,
  onNew,
}: Readonly<{
  userId: string;
  draft: TripDraft | null;
  form: NewTrip | null;
  onNew: () => void;
}>) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const name = form ? tripName(form, placeForAirport) : draft?.name;
  const go = () =>
    router.replace(
      form ? "/trips/new?continue=1" : "/trips/review",
    );
  const fresh = async () => {
    setBusy(true);
    try {
      if (draft) await api.drafts.discard(draft.trip_id);
    } catch (error) {
      // Gone already, or tracked elsewhere: either way there is nothing left to discard.
      if (!(error instanceof ApiError && error.status === 404)) {
        toast.error(problemText(error));
        setBusy(false);
        return;
      }
    }
    saveForm(userId, null);
    onNew();
  };
  return (
    <Sheet
      title="Continue your draft?"
      opener="new-trip"
      onClose={() => router.replace("/trips")}
    >
      <p>You have a trip that isn't tracked yet. Starting a new one discards it.</p>
      <button
        type="button"
        className={`${compare.yellow} ${compare.fill}`}
        onClick={go}
      >
        Continue {name || "your draft"}
      </button>
      <button
        type="button"
        className={`${compare.border} ${compare.fill}`}
        disabled={busy}
        onClick={() => void fresh()}
      >
        Start a new trip
      </button>
    </Sheet>
  );
}

/** A labelled on/off row. */
export function Toggle({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}>) {
  const id = useId();
  return (
    <label className={styles.toggle} htmlFor={id}>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

function Segments<Key extends string>({
  legend,
  options,
  value,
  onChange,
}: Readonly<{
  legend: string;
  options: readonly (readonly [Key, string])[];
  value: Key;
  onChange: (key: Key) => void;
}>) {
  return (
    <fieldset
      className={styles.segments}
      style={{ "--count": options.length } as React.CSSProperties}
    >
      <legend className="sr-only">{legend}</legend>
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}

/** The server says that a Pinpoints route can't be used any more. */
const isSpent = (error: unknown) =>
  error instanceof ApiError && (error.status === 410 || Boolean(error.type?.endsWith("draft-confirmation-used")));

const EXACT = [
  ["exact", "Exact dates"],
  ["window", "Flexible window"],
] as const;

function Builder({
  userId,
  opened,
}: Readonly<{ userId: string; opened: Opened }>) {
  const router = useRouter();
  const { compareWeeks, multiCityTrips } = useFeatures();
  const today = localToday();
  const latest = addDays(today, HORIZON_DAYS);
  const [form, setForm] = useState(opened.form);
  const { draft, ended = null, arrival = null } = opened;
  const [over, setOver] = useState(false);
  /** One press of See prices, its retries included. Another form is another one. */
  const confirmation = useRef<{ of: NewTrip; key: string } | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sheet, setSheet] = useState<"leave" | { failed: string } | null>(null);
  const problemRef = useRef<HTMLParagraphElement>(null);

  const keep = (next: NewTrip) => {
    setForm(next);
    setShown(null);
    saveForm(
      userId,
      arrival || isStarted(next) ? { form: next, draftId: draft?.trip_id ?? ended, arrival } : null,
    );
  };
  const set = (change: Partial<NewTrip>) =>
    keep(editTrip(form, change, placeForAirport));
  const window = form.kind === "round_trip" && form.flexible && compareWeeks;
  // With the finder switched off, a window kept from before is exact dates again.
  const trip = window === form.flexible ? form : { ...form, flexible: window };
  const problem = tripProblem(trip, today);
  const card = recap(trip, problem, placeForAirport);
  const multi = form.kind === "multi_city";
  const hotelOnly = form.kind === "hotel";
  const kinds = TRIP_KINDS.filter(
    ([kind]) => kind !== "multi_city" || multiCityTrips || multi,
  );

  /** What this form becomes leads back to Pinpoints, if it began there. */
  const leadBack = (id: string) => {
    if (arrival) keepWayBack(id, arrival.back || PINPOINTS_URL);
    else passWayBack(draft?.trip_id ?? ended, id);
  };
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (sending || window) return;
    if (problem) {
      setShown(problem);
      requestAnimationFrame(() =>
        problemRef.current?.scrollIntoView?.({ block: "center" }),
      );
      return;
    }
    setSending(true);
    try {
      const payload = tripPayload(trip, placeForAirport);
      let saved = false;
      if (draft) {
        try {
          await api.drafts.update(draft.trip_id, payload);
          saved = true;
        } catch (error) {
          // It ended while it was being edited. What is on screen is enough to start again.
          const over =
            error instanceof ApiError && [404, 410].includes(error.status);
          if (!over) throw error;
        }
      }
      if (!saved) {
        if (confirmation.current?.of !== form)
          confirmation.current = { of: form, key: crypto.randomUUID() };
        const made = await api.drafts.create(
          arrival
            ? { ...payload, source: arrival.source, expires_at: new Date(arrival.until).toISOString() }
            : { ...payload, source: "vpt", continues: draft?.trip_id ?? ended },
          confirmation.current.key,
        );
        leadBack(made.trip_id);
      }
      saveForm(userId, null);
      router.push("/trips/review");
    } catch (error) {
      setSending(false);
      if (arrival && isSpent(error)) {
        saveForm(userId, null);
        setOver(true);
        return;
      }
      if (error instanceof ApiError && error.status < 500)
        confirmation.current = null;
      setSheet({ failed: problemText(error) });
      logClientEvent("draft.save.failed", {
        message: errorMessage(error),
        level: "warn",
        context: {
          status: error instanceof ApiError ? error.status : undefined,
        },
      });
    }
  };
  const discard = async () => {
    saveForm(userId, null);
    if (draft)
      await api.drafts.discard(draft.trip_id).catch((error) => {
        if (!(error instanceof ApiError && error.status === 404))
          toast.error(problemText(error));
      });
    router.push("/trips");
  };
  const leave = () => {
    if (arrival || isStarted(form)) setSheet("leave");
    else router.push("/trips");
  };

  const day = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    min = today,
  ) => (
    <Field label={label}>
      {(id) => (
        <input
          id={id}
          type="date"
          min={min}
          max={latest}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
  const count = (
    label: string,
    key: "adults" | "rooms" | "nights",
    min: number,
    max: number,
  ) => (
    <Field label={label}>
      {(id) => (
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={form[key]}
          onChange={(event) => set({ [key]: event.target.value })}
        />
      )}
    </Field>
  );
  const airport = (
    label: string,
    value: string,
    onChange: (code: string) => void,
    arrival = false,
  ) => (
    <Field label={label}>
      {(id) => (
        <AirportAutocomplete
          id={id}
          icon={arrival ? "arrival" : "departure"}
          value={value}
          onChange={(code) => onChange(code.trim().toUpperCase().length === 3 ? code.trim().toUpperCase() : code)}
          searchLocations={api.locations.search}
          placeholder="City or airport"
        />
      )}
    </Field>
  );

  let route: ReactNode;
  if (multi)
    route = (
      <>
        {form.flights.map((flight, index) => (
          <section
            // biome-ignore lint/suspicious/noArrayIndexKey: flights have no identity but their place
            key={index}
            className={styles.leg}
            aria-label={`Flight ${index + 1}`}
          >
            <div className={styles.legHead}>
              <b>Flight {index + 1}</b>
              {form.flights.length > 2 && (
                <button
                  type="button"
                  className={compare.link}
                  onClick={() => keep(removeFlight(form, index, placeForAirport))}
                >
                  Remove<span className="sr-only"> flight {index + 1}</span>
                </button>
              )}
            </div>
            <div className={compare.pair}>
              {airport("From", flight.origin, (origin) =>
                keep(editFlight(form, index, { origin }, placeForAirport)),
              )}
              {airport(
                "To",
                flight.destination,
                (destination) =>
                  keep(
                    editFlight(form, index, { destination }, placeForAirport),
                  ),
                true,
              )}
            </div>
            {day(
              "Departure",
              flight.date,
              (date) => keep(editFlight(form, index, { date }, placeForAirport)),
              form.flights[index - 1]?.date || today,
            )}
          </section>
        ))}
        {form.flights.length < MAX_FLIGHTS && (
          <button
            type="button"
            className={`${compare.link} ${styles.add}`}
            onClick={() => keep(addFlight(form))}
          >
            <Plus size={18} aria-hidden="true" />
            Add another flight
          </button>
        )}
      </>
    );
  else
    route = (
      <>
        <div className={hotelOnly ? undefined : compare.pair}>
          {!hotelOnly &&
            airport("From", form.origin, (origin) => set({ origin }))}
          {airport(
            hotelOnly ? "Stay in" : "To",
            form.destination,
            (destination) => set({ destination }),
            true,
          )}
        </div>
        {form.kind === "round_trip" && compareWeeks && (
          <Segments
            legend="Dates"
            options={EXACT}
            value={window ? "window" : "exact"}
            onChange={(dates) => set({ flexible: dates === "window" })}
          />
        )}
        <div className={form.kind === "one_way" ? undefined : compare.pair}>
          {window ? (
            <>
              {day("First departure", form.first, (first) => set({ first }))}
              {day("Last departure", form.last, (last) => set({ last }), form.first)}
            </>
          ) : (
            <>
              {day(hotelOnly ? "Check-in" : "Depart", form.depart, (depart) =>
                keep(moveDeparture(form, depart, placeForAirport)),
              )}
              {form.kind !== "one_way" &&
                day(
                  hotelOnly ? "Check-out" : "Return",
                  form.back,
                  (back) => set({ back }),
                  form.depart,
                )}
            </>
          )}
        </div>
      </>
    );

  const hotel = hotelOnly || form.hotel;
  const airlineOptions: (readonly [string, string])[] = [
    ["", "Any airline"],
    // One the list has no name for can come from a Pinpoints link.
    ...(form.airlines.length > 1 || form.airlines.some((code) => !AIRLINE_NAMES[code])
      ? [[form.airlines.join(","), onlyAirlines(form.airlines)] as const]
      : []),
    ...AIRLINES,
  ];

  if (over && arrival)
    return (
      <BoardPage testId="new-trip" chatKey="vacation-tracker-new-chat-expanded">
        <Over arrival={arrival} />
      </BoardPage>
    );
  return (
    <BoardPage
      testId="new-trip"
      chatKey="vacation-tracker-new-chat-expanded"
      className={styles.builder}
    >
      <div className={shared.title}>
        <h1 className={shared.name}>{draft ? "Edit trip" : "New trip"}</h1>
        <button
          type="button"
          id="leave-form"
          className={`${compare.link} ${styles.leave}`}
          onClick={leave}
        >
          Cancel
        </button>
      </div>
      <form className={styles.build} onSubmit={submit} noValidate>
        <div className={styles.fields}>
          <Segments
            legend="Kind of trip"
            options={kinds}
            value={form.kind}
            onChange={(kind) => keep(switchKind(form, kind, placeForAirport))}
          />
          {compareWeeks &&
            form.flexible &&
            (multi || form.kind === "one_way") && (
              <p className={compare.hint}>
                Flexible dates are available for round trips. Your window is
                saved.
              </p>
            )}
          {route}
          <div className={compare.pair}>
            {count("Adults", "adults", 1, 9)}
            {window
              ? count("Nights away", "nights", 3, 14)
              : hotel && count("Rooms", "rooms", 1, 9)}
          </div>
          {!hotelOnly && (
            <Toggle
              label="Include a hotel"
              hint={
                multi
                  ? "One stay at your first destination"
                  : "Price the whole stay with taxes"
              }
              checked={form.hotel}
              onChange={(on) => set({ hotel: on })}
            />
          )}
          {hotel && (
            <div className={styles.stay}>
              <div className={compare.pair}>
                <Field label="Hotel city">
                  {(id) => (
                    <input
                      id={id}
                      type="text"
                      maxLength={200}
                      value={form.city}
                      onChange={(event) => set({ city: event.target.value })}
                    />
                  )}
                </Field>
                <Choice
                  label="Hotel stars"
                  value={form.stars === null ? "" : String(form.stars)}
                  options={
                    form.stars !== null && form.stars < 3
                      ? [
                          ...STARS,
                          [String(form.stars), `${form.stars}★ or higher`],
                        ]
                      : STARS
                  }
                  onChange={(stars) =>
                    set({ stars: stars ? Number(stars) : null })
                  }
                />
              </div>
              {window && count("Rooms", "rooms", 1, 9)}
              {asksStay(trip) && (
                <div className={compare.pair}>
                  {day("Check-in", form.checkIn, (checkIn) => set({ checkIn }))}
                  {day(
                    "Check-out",
                    form.checkOut,
                    (checkOut) => set({ checkOut }),
                    form.checkIn || today,
                  )}
                </div>
              )}
              {asksStay(trip) && (
                <p className={compare.hint}>
                  Landing the next day? Check in then, so you don't pay for an
                  extra night.
                </p>
              )}
            </div>
          )}
          {!hotelOnly && (
            <details className={`${compare.prefs} ${styles.prefs}`}>
              <summary>
                Flight preferences <small>{fareSummary(form)}</small>
              </summary>
              <div className={compare.pair}>
                <Choice
                  label="Cabin"
                  value={form.cabin}
                  options={CABINS}
                  onChange={(cabin) => set({ cabin })}
                />
                <Choice
                  label="Stops"
                  value={form.stops}
                  options={STOPS}
                  onChange={(stops) => set({ stops })}
                />
              </div>
              <Choice
                label="Airline"
                value={form.airlines.join(",")}
                options={airlineOptions}
                onChange={(codes) =>
                  set({ airlines: codes ? codes.split(",") : [] })
                }
              />
              <Toggle
                label={FARE_SETTINGS.basic.title}
                hint="Seat selection may cost extra"
                checked={form.basicFares}
                onChange={(basicFares) => set({ basicFares })}
              />
              <Toggle
                label={FARE_SETTINGS.agencies.title}
                hint="Seller terms can vary"
                checked={form.agencyFares}
                onChange={(agencyFares) => set({ agencyFares })}
              />
            </details>
          )}
          {shown && (
            <p ref={problemRef} className={compare.refused} role="alert">
              {shown}
            </p>
          )}
        </div>
        <aside className={styles.recap} aria-label="Your itinerary">
          <section className={styles.card}>
            <span className={shared.kicker}>
              {window ? "Best Week Finder" : "Your itinerary"}
            </span>
            <h2>{card.title}</h2>
            <p>{card.when}</p>
            <div className={styles.lines}>
              <Line icon={<Users size={18} />} label="Travelers">
                {card.party}
              </Line>
              {card.flights && (
                <Line icon={<Plane size={18} />} label="Flights">
                  {card.flights}
                </Line>
              )}
              {card.stay && (
                <Line icon={<BedDouble size={18} />} label="Hotel">
                  {card.stay}
                </Line>
              )}
            </div>
            {card.checkIn && <p>{card.checkIn}</p>}
            {!window && (
              <button
                type="submit"
                id="see-prices"
                className={`${compare.yellow} ${compare.fill} ${styles.see}`}
                aria-disabled={sending || undefined}
              >
                {sending ? "Checking…" : "See prices"}
              </button>
            )}
          </section>
          {!window && (
            <p className={compare.hint}>
              Review prices before tracking. No booking is made.
            </p>
          )}
        </aside>
      </form>
      {window && (
        <div className={styles.window}>
          <StartBox
            wanted={
              problem
                ? { problem }
                : readDraft(windowSearch(trip), null, today)
            }
            runLabel="Compare dates"
            onStarted={(comparison) => {
              leadBack(comparison.id);
              saveForm(userId, null);
              router.push("/trips/compare");
            }}
          />
          <p className={compare.hint}>Only verified dates can be tracked.</p>
        </div>
      )}

      {sheet === "leave" && (
        <Sheet
          title="Leave this trip?"
          opener="leave-form"
          onClose={() => setSheet(null)}
        >
          <p>Your draft stays in this browser until you discard it.</p>
          <button
            type="button"
            className={`${compare.yellow} ${compare.fill}`}
            onClick={() => router.push("/trips")}
          >
            Save draft and leave
          </button>
          <button
            type="button"
            className={`${compare.border} ${compare.fill}`}
            onClick={() => void discard()}
          >
            Discard draft
          </button>
          <button
            type="button"
            className={`${compare.border} ${compare.fill}`}
            onClick={() => setSheet(null)}
          >
            Keep editing
          </button>
        </Sheet>
      )}
      {sheet !== null && typeof sheet === "object" && (
        <Sheet
          title="Prices unavailable"
          opener="see-prices"
          onClose={() => setSheet(null)}
        >
          <p role="alert">{sheet.failed}</p>
          <p>Your trip is saved as a draft.</p>
          <button
            type="button"
            className={`${compare.yellow} ${compare.fill}`}
            onClick={() => {
              setSheet(null);
              void submit();
            }}
          >
            Try again
          </button>
          <button
            type="button"
            className={`${compare.border} ${compare.fill}`}
            onClick={() => setSheet(null)}
          >
            Edit trip
          </button>
        </Sheet>
      )}
    </BoardPage>
  );
}

/** One line of a dark card: what, and how much. */
export function Line({
  icon,
  label,
  children,
}: Readonly<{ icon: ReactNode; label: string; children: ReactNode }>) {
  return (
    <div className={styles.line}>
      <span>
        <i aria-hidden="true">{icon}</i>
        {label}
      </span>
      <b>{children}</b>
    </div>
  );
}
