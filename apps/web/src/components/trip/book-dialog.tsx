"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  api,
  ApiError,
  sellerUrl,
  type BookingOption,
  type BookingOptions,
  type BookingTicket,
  type PurchaseKind,
} from "@/lib/api";
import {
  arrivedLine,
  BOOK_COPY,
  BOOK_FAILED,
  checkedLine,
  moveLine,
  openedTotal,
  othersLine,
  splitOptions,
  type Opened,
} from "@/lib/booking";
import { formatMoney } from "@/lib/purchases";
import styles from "./book-dialog.module.css";

function Option({ option, onOpen }: Readonly<{ option: BookingOption; onOpen: () => void }>) {
  const includes = option.includes ?? [];
  return (
    <li className={styles.option}>
      <div className={styles.seller}>
        <b>{option.seller}</b>
        {option.name && <span>{option.name}</span>}
        {option.tracked && <span className={styles.tracked}>The price you track</span>}
      </div>
      <b className={styles.price}>{formatMoney(option.price)}</b>
      {includes.length > 0 && (
        <ul className={styles.includes}>
          {includes.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {option.link ? (
        <a
          className={`${buttonVariants({ variant: option.tracked ? "default" : "outline" })} ${styles.open}`}
          href={sellerUrl(option.link)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onOpen}
        >
          Book at {option.seller}
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ) : (
        <p className={styles.noLink}>No link to this seller. Look for it on their site.</p>
      )}
    </li>
  );
}

function Ticket({
  kind,
  ticket,
  onOpen,
}: Readonly<{ kind: PurchaseKind; ticket: BookingTicket; onOpen: (option: BookingOption) => void }>) {
  const { fits, others } = splitOptions(ticket);
  const [showsOthers, setShowsOthers] = useState(false);
  const move = moveLine(ticket);
  const list = (options: BookingOption[]) => (
    <ul className={styles.options}>
      {options.map((option, i) => (
        <Option
          key={`${option.seller}-${option.name ?? ""}-${option.price}-${i}`}
          option={option}
          onOpen={() => onOpen(option)}
        />
      ))}
    </ul>
  );
  return (
    <section className={styles.ticket} aria-label={ticket.title}>
      <h3>{ticket.title}</h3>
      <p className={styles.detail}>{ticket.detail}</p>
      {move && <p className={styles.move}>{move}</p>}
      {ticket.note && <p>{ticket.note}</p>}
      {ticket.problem && <p>{ticket.problem}</p>}
      {fits.length > 0 && list(fits)}
      {fits.length === 0 && others.length > 0 && <p>Nothing for sale now fits this trip&apos;s settings.</p>}
      {others.length > 0 &&
        (showsOthers ? (
          list(others)
        ) : (
          <Button type="button" variant="outline" className={styles.more} onClick={() => setShowsOthers(true)}>
            {othersLine(kind, others.length)}
          </Button>
        ))}
    </section>
  );
}

type Answer = { found: BookingOptions } | { error: string } | null;

function BookContent({
  tripId,
  kind,
  onBooked,
}: Readonly<{ tripId: string; kind: PurchaseKind; onBooked: (paid: number, listed: string | null) => void }>) {
  const copy = BOOK_COPY[kind];
  const [answer, setAnswer] = useState<Answer>(null);
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<Opened>({});

  useEffect(() => {
    let current = true;
    api.trips.bookingOptions(tripId, kind).then(
      (found) => current && setAnswer({ found }),
      (err: unknown) =>
        current && setAnswer({ error: (err instanceof ApiError && err.detail) || BOOK_FAILED }),
    );
    return () => {
      current = false;
    };
  }, [tripId, kind, attempt]);

  const found = answer && "found" in answer ? answer.found : null;
  const paid = found ? openedTotal(found.tickets, opened) : null;
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{copy.title}</AlertDialogTitle>
        <AlertDialogDescription>{found ? checkedLine(found) : "You book and pay on the seller's site."}</AlertDialogDescription>
      </AlertDialogHeader>
      <p className="sr-only" role="status">
        {found ? arrivedLine(found) : answer === null ? copy.loading : ""}
      </p>
      <div className={styles.body} aria-busy={answer === null}>
        {answer === null && (
          <p className={styles.loading} aria-hidden="true">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            {copy.loading}
          </p>
        )}
        {answer && "error" in answer && (
          <>
            <p role="alert">{answer.error}</p>
            <Button
              type="button"
              variant="outline"
              className={styles.more}
              onClick={() => {
                setAnswer(null);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          </>
        )}
        {found?.tickets.map((ticket, i) => (
          <Ticket
            key={ticket.ticket_id ?? ticket.title}
            kind={kind}
            ticket={ticket}
            onOpen={(option) => setOpened((now) => ({ ...now, [i]: option }))}
          />
        ))}
      </div>
      <AlertDialogFooter className={styles.footer}>
        {paid !== null && <b className={styles.asked}>{copy.asked}</b>}
        <AlertDialogCancel type="button">{paid === null ? "Close" : "Not yet"}</AlertDialogCancel>
        {paid !== null && (
          <Button type="button" onClick={() => onBooked(paid, opened[0]?.free_cancellation_until ?? null)}>
            Yes, I booked
          </Button>
        )}
      </AlertDialogFooter>
    </>
  );
}

/**
 * Who sells the trip's flights or hotel now, each with a link to the seller's
 * own page. Once a seller was opened for every ticket it asks whether the user
 * booked, and `onBooked` gets what those prices come to and, for a hotel, the last
 * day the listing says it can be cancelled for free. Open while `kind` is set.
 */
export function BookDialog({
  tripId,
  kind,
  onClose,
  onBooked,
}: Readonly<{
  tripId: string;
  kind: PurchaseKind | null;
  onClose: () => void;
  onBooked: (kind: PurchaseKind, paid: number, listed: string | null) => void;
}>) {
  return (
    <AlertDialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent className={styles.dialog} data-testid="book-dialog">
        {kind && <BookContent key={kind} tripId={tripId} kind={kind} onBooked={(paid, listed) => onBooked(kind, paid, listed)} />}
      </AlertDialogContent>
    </AlertDialog>
  );
}
