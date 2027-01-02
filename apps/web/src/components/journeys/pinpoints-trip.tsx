"use client";

import { ArrowLeft, CalendarDays, Check, ChevronRight, Pencil } from "lucide-react";
import Link from "next/link";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import compare from "@/components/compare/compare.module.css";
import { Field, localToday } from "@/components/compare/search-sheet";
import { ProviderButton } from "@/components/provider-button";
import { BoardBand } from "@/components/trip-detail/board-band";
import { Sheet } from "@/components/trip-detail/sheets";
import shared from "@/components/trip-detail/trip-detail.module.css";
import { AirportAutocomplete } from "@/components/trip-form/airport-autocomplete";
import { AIRLINE_NAMES } from "@/lib/airlines";
import { searchAirports } from "@/lib/airport-search";
import {
  type Ended,
  NOT_CARRIED,
  PINPOINTS_URL,
  type PinpointsRoute,
  previewOf,
  routeQuery,
  stillWaiting,
  type Waiting,
} from "@/lib/pinpoints";
import { keepRoute } from "@/lib/pinpoints-store";
import { placeForAirport } from "@/lib/trip-suggestions";
import styles from "./journeys.module.css";

const YELLOW = `${compare.yellow} ${compare.fill}`;
const BORDER = `${compare.border} ${compare.fill}`;
const ORIGIN = "pinpoints-origin";

function Group({ icon, title, children }: Readonly<{ icon: ReactNode; title: string; children: ReactNode }>) {
  return (
    <section className={shared.group}>
      <div className={shared.groupHead}>
        <h2>
          <span className={shared.mode} aria-hidden="true">
            {icon}
          </span>
          {title}
        </h2>
      </div>
      {children}
    </section>
  );
}

/** A Pinpoints route before it becomes a trip: what came along, and what is still to be chosen. */
export function PinpointsPreview({
  waiting,
  onCancel,
  onLater = () => keepRoute({ ...waiting, stage: "later" }),
  focused = false,
  children,
}: Readonly<{
  waiting: Waiting;
  onCancel: () => void;
  onLater?: () => void;
  /** It took the place of what was pressed, so the keyboard starts at its heading. */
  focused?: boolean;
  /** How to go on from here. */
  children: ReactNode;
}>) {
  const { route } = waiting;
  const [changing, setChanging] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focused) heading.current?.focus();
  }, [focused]);
  const text = previewOf(route, localToday(), placeForAirport, (code) => AIRLINE_NAMES[code] ?? code);
  return (
    <>
      <div className={shared.title}>
        <div>
          <h1 ref={heading} tabIndex={-1} className={shared.name}>
            Your Pinpoints trip
          </h1>
          <p className={styles.counts}>Review before you track</p>
        </div>
        <button type="button" className={styles.textLink} onClick={onCancel}>
          Cancel
        </button>
      </div>
      <div className={styles.journey}>
        <aside>
          <section className={styles.card} aria-label="Route" data-testid="pinpoints-route">
            <span className={shared.kicker}>{text.kicker}</span>
            <h2>{text.title}</h2>
            <p>{text.places}</p>
            <div className={styles.lines}>
              <div className={styles.line}>
                <span>
                  <i aria-hidden="true">
                    <CalendarDays size={18} />
                  </i>
                  Suggested month
                </span>
                <b>{text.month ?? "None"}</b>
              </div>
            </div>
            {(route.origin || route.dest) && (
              <button type="button" id={ORIGIN} className={styles.cardLink} onClick={() => setChanging(true)}>
                {route.origin ? "Change origin" : "Add where you leave from"}
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            )}
          </section>
        </aside>
        <div className={styles.carried}>
          {text.carried && (
            <Group icon={<Check size={16} />} title="Carried over">
              <p>{text.carried}</p>
            </Group>
          )}
          <Group icon={<Pencil size={15} />} title="Confirm in Tracker">
            <p>{text.confirm}</p>
            <p className={compare.hint}>{NOT_CARRIED}</p>
          </Group>
          <div className={styles.onward}>
            {children}
            <p className={compare.hint}>No prices are checked until you ask. This draft lasts 30 minutes.</p>
            <button type="button" className={styles.textLink} onClick={onLater}>
              Finish later
            </button>
          </div>
        </div>
      </div>
      {changing && (
        <OriginSheet
          route={route}
          onSave={(origin) => {
            keepRoute({ ...waiting, route: { ...route, origin } });
            setChanging(false);
          }}
          onClose={() => setChanging(false)}
        />
      )}
    </>
  );
}

function OriginSheet({
  route,
  onSave,
  onClose,
}: Readonly<{ route: PinpointsRoute; onSave: (origin: string) => void; onClose: () => void }>) {
  const [origin, setOrigin] = useState(route.origin ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const save = (text: string) => {
    const code = text.trim().toUpperCase();
    if (!placeForAirport(code)) setProblem("Choose an airport from the list.");
    else if (code === route.dest) setProblem("That's where you're going. Choose another airport.");
    else onSave(code);
  };
  return (
    <Sheet title="Where do you leave from?" opener={ORIGIN} onClose={onClose}>
      <form
        className={`${styles.fields} ${styles.originForm}`}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          save(origin);
        }}
      >
        <Field label="From">
          {(id) => (
            <AirportAutocomplete
              id={id}
              value={origin}
              onChange={(code) => {
                setOrigin(code);
                setProblem(null);
              }}
              onSelect={({ code }) => save(code)}
              searchLocations={searchAirports}
              placeholder="City or airport"
            />
          )}
        </Field>
        {problem && (
          <p role="alert" className={styles.wrong}>
            {problem}
          </p>
        )}
        <button type="submit" className={YELLOW}>
          Save
        </button>
      </form>
    </Sheet>
  );
}

/** A short page that a route can lead to: a heading, a line, and what to do next. */
function Notice({ title, lead, children }: Readonly<{ title: string; lead: string; children: ReactNode }>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className={styles.handoff}>
      <h1 ref={heading} tabIndex={-1} className={shared.name}>
        {title}
      </h1>
      <p className={styles.lead}>{lead}</p>
      {children}
    </div>
  );
}

/** The link is no good any more. `onward` leaves it behind. */
export function PinpointsEnded({
  ended,
  signedIn,
  onward,
}: Readonly<{ ended: Ended; signedIn: boolean; onward: () => void }>) {
  return (
    <Notice
      title="Start again from Pinpoints"
      lead="This link expired, was already used or belongs to another account. Your saved trips haven't changed."
    >
      <a href={ended.back} className={YELLOW}>
        Return to saved routes
      </a>
      <button type="button" className={BORDER} onClick={onward}>
        {signedIn ? "Continue to Tracker" : "Start without a draft"}
      </button>
    </Notice>
  );
}

/**
 * The same route in the iPhone app. It isn't in the App Store yet, so there is no button to get it.
 */
function OnIphone({ route, onBack }: Readonly<{ route: PinpointsRoute; onBack: () => void }>) {
  return (
    <>
      <button type="button" className={styles.textLink} onClick={onBack}>
        <ArrowLeft size={17} aria-hidden="true" />
        Back to preview
      </button>
      <Notice
        title="Continue on iPhone"
        lead="Your route is ready. After installing Vacation Price Tracker, open the same link again from Pinpoints."
      >
        <a href={`vpt://trip/new?${routeQuery(route)}`} className={YELLOW}>
          Open app
        </a>
        <a href={route.return_to ?? PINPOINTS_URL} className={styles.textLink}>
          Return to Pinpoints
        </a>
      </Notice>
    </>
  );
}

/** What someone who isn't signed in sees of the route that waits here. */
export function PinpointsWelcome({
  waiting,
  apple,
  failed,
}: Readonly<{ waiting: Waiting; apple: boolean; failed: boolean }>) {
  const [iphone, setIphone] = useState(false);
  const [returned, setReturned] = useState(false);
  const now = stillWaiting(waiting, null);
  const drop = () => keepRoute(null);
  /** Back to the preview from another view. */
  const show = (change: () => void) => {
    setReturned(true);
    change();
  };
  let body: ReactNode;
  if ("ended" in now) body = <PinpointsEnded ended={now} signedIn={false} onward={drop} />;
  else if (iphone) body = <OnIphone route={now.route} onBack={() => show(() => setIphone(false))} />;
  else if (now.stage === "later")
    body = (
      <Notice title="Resume your trip" lead="Your Pinpoints draft is waiting. You can finish sign-in without starting a new trip.">
        <button type="button" className={YELLOW} onClick={() => show(() => keepRoute({ ...waiting, stage: "new" }))}>
          Resume draft
        </button>
        <button type="button" className={BORDER} onClick={drop}>
          Discard draft
        </button>
      </Notice>
    );
  else {
    // Reviewed here, so the form comes next once the account is known.
    const accept = () => keepRoute({ ...waiting, stage: "accepted" });
    body = (
      <PinpointsPreview waiting={waiting} onCancel={drop} focused={returned}>
        {failed && (
          <p role="alert" className={styles.wrong}>
            The sign-in didn&apos;t work. Please try again.
          </p>
        )}
        {now.route.source === "pinpoints_ios" && (
          <button type="button" className={YELLOW} onClick={() => setIphone(true)}>
            Open in the iPhone app
          </button>
        )}
        <div className={styles.providers}>
          <ProviderButton provider="google" className={styles.provider} onPress={accept}>
            Sign in with Google
          </ProviderButton>
          {apple && (
            <ProviderButton provider="apple" className={styles.provider} onPress={accept}>
              Sign in with Apple
            </ProviderButton>
          )}
        </div>
        <p className={styles.agree}>
          By continuing, you accept our <Link href="/terms">Terms</Link>. <Link href="/privacy">Privacy</Link>
        </p>
      </PinpointsPreview>
    );
  }
  return (
    <main className={shared.page} data-scroll="page" data-testid="pinpoints-welcome">
      <BoardBand chat={null} locked />
      <div className={shared.shell}>{body}</div>
    </main>
  );
}
