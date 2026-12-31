import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_LAST_UPDATED, OPERATOR_NAME, legalContactEmail, legalGoverningLaw } from "../../../lib/legal";
import styles from "../legal.module.css";

export const metadata: Metadata = {
  title: "Terms · Vacation Price Tracker",
  description: "The agreement between you and Vacation Price Tracker.",
};

// Read LEGAL_CONTACT_EMAIL / LEGAL_GOVERNING_LAW per request, not at build time.
export const dynamic = "force-dynamic";

export default function TermsPage() {
  const contact = legalContactEmail();
  const governingLaw = legalGoverningLaw();

  return (
    <article className={styles.doc}>
      <h1>Terms of service</h1>
      <p>
        By using Vacation Price Tracker you agree to these terms with {OPERATOR_NAME}, who runs it
        (&quot;we&quot; below). They are short.
      </p>

      <h2>The service</h2>
      <p>
        Vacation Price Tracker watches flight and hotel prices for trips you set up, shows how
        they change over time, and can alert you when a price drops below a target you choose. It
        is a tracker, not a travel agent: you cannot book anything here, and we are not a party to
        any booking you make elsewhere. The service is provided as it is.
      </p>

      <h2>Prices are not guaranteed</h2>
      <ul>
        <li>
          Prices come from an outside source, SearchApi, which reads Google Flights and Google
          Hotels. They can be wrong, out of date, or gone by the time you look. Always check the price and the fare
          rules with the airline, hotel or seller before you book.
        </li>
        <li>
          Some fares carry conditions set by the airline or seller. Whether a fare suits you, and
          whether you may use it, is between you and them.
        </li>
        <li>
          Alerts are sent on a best-effort basis. A price check can fail or run late, and an email
          or notification can go missing. Do not rely on an alert as your only way to catch a
          price.
        </li>
      </ul>

      <h2>The assistant</h2>
      <p>
        The chat assistant is off until you allow it. It uses AI to search and to create or change trips for you. It can
        misunderstand a request or state something that is wrong. Check what it did, and check any
        price or itinerary it mentions, before you act on it.
      </p>

      <h2>Subscriptions</h2>
      <p>
        Some accounts are free. Everyone else needs a subscription to use the service. The
        website and the app show the price, the free trial if there is one, and the date of the
        first payment before you agree to anything.
      </p>
      <ul>
        <li>
          <strong>Free trial.</strong> You add a way to pay when the trial starts. Unless you
          cancel before it ends, the first payment is taken that day. With Apple, cancel at least
          24 hours before it ends. There is one trial per person.
        </li>
        <li>
          <strong>Renewal.</strong> A subscription renews every month at the price you agreed to
          until you cancel it. If the price changes, you are told first. If a payment fails, you
          keep the days you have paid for, and then the app locks until it is paid.
        </li>
        <li>
          <strong>Cancelling.</strong> Cancel at any time from Settings, or with Apple if you
          subscribed in the iPhone app. Apple needs at least 24 hours before the next payment,
          or it still takes that one. You keep access until the end of the time you paid for.
        </li>
        <li>
          <strong>Who takes the payment.</strong> On the website, Link (part of Stripe) sells the
          subscription, collects any tax and appears on your statement as LINK.COM. In the iPhone
          app, Apple does. One subscription works in both places.
        </li>
        <li>
          <strong>Refunds.</strong> Ask the one who took the payment: Link for the website, Apple
          for the iPhone app. Email us if you get stuck.
        </li>
        <li>
          <strong>14 days to withdraw, in the EU and the UK.</strong> You can end the contract
          without a reason within 14 days of subscribing, and again within 14 days of your first
          payment. On the website, use &ldquo;Withdraw from contract here&rdquo; in Settings, or
          email us: access ends right away and you get that payment back in full. In the iPhone
          app, Apple handles it, in your Apple account under Purchase History.
        </li>
        <li>
          <strong>When it ends.</strong> The app locks and price checks stop. Your trips and their
          history are kept, and come back if you subscribe again, without prices for the days in
          between.
        </li>
      </ul>

      <h2>Your account</h2>
      <ul>
        <li>
          You sign in with Google or Apple. Keep that account secure: anyone who can use it can use your
          Vacation Price Tracker account.
        </li>
        <li>Sign-in may be limited to invited accounts.</li>
        <li>
          There are limits on use, such as the number of trips you can track and the number of
          requests you can make in a day. They may change.
        </li>
        <li>
          You can delete your account at any time from Settings. See{" "}
          <Link href="/account-deletion">how account deletion works</Link> and the{" "}
          <Link href="/privacy">privacy policy</Link>.
        </li>
      </ul>

      <h2>Acceptable use</h2>
      <p>
        Do not use the service to collect or resell price data, do not use automated clients to
        get around its limits, and do not try to reach anyone else&apos;s data or interfere with
        the service.
      </p>

      <h2>Ending or changing the service</h2>
      <p>
        We may suspend or close accounts that abuse the service or break these terms. We may also
        change or shut down the service; if we shut it down we will give notice here or by email
        where we reasonably can.
      </p>

      <h2>Disclaimers and limitation of liability</h2>
      <p>
        The service is provided &quot;as is&quot; without warranty of any kind. To the extent the
        law allows, we are not liable for indirect, incidental or consequential losses arising
        from your use of it, including a fare you missed or a booking you made because of
        something shown here. To the same extent, our total liability for any claim related to the service is limited
        to the amount you paid for it in the 12 months before the claim, which for a free
        account is zero.
      </p>
      <p>
        Nothing in these terms takes away rights you have as a consumer under the law where you
        live, or limits liability that the law does not let us limit.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        When these terms change we update this page and the date below. If you keep using the
        service after a change, the new terms apply.
      </p>

      <h2>Governing law</h2>
      <p>
        These terms are governed by the laws of {governingLaw}, without regard to
        conflict-of-law rules. If you live in the EU or the UK, you keep the consumer protection of
        your own country&apos;s law and can go to court there.
      </p>

      <h2 id="contact">Contact</h2>
      <p>
        Questions: <a href={`mailto:${contact}`}>{contact}</a>.
      </p>
      <p className={styles.updated}>Last updated: {LEGAL_LAST_UPDATED}</p>
    </article>
  );
}
