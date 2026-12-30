import type { Metadata } from "next";
import Link from "next/link";
import { legalContactEmail } from "../../../lib/legal";
import styles from "../legal.module.css";

export const metadata: Metadata = {
  title: "Support · Vacation Price Tracker",
  description: "How to get help with Vacation Price Tracker, and answers to common questions.",
};

// Read LEGAL_CONTACT_EMAIL per request instead of baking it in at build time.
export const dynamic = "force-dynamic";

// The App Store listing's Support URL. It must open signed out, and every
// answer describes what the apps do today: change one when the behavior or the
// name of a button or setting changes.
export default function SupportPage() {
  const contact = legalContactEmail();

  return (
    <article className={styles.doc}>
      <h1>Support</h1>
      <p>
        For help with Vacation Price Tracker, on the website or in the mobile app, email{" "}
        <a href={`mailto:${contact}`}>{contact}</a>. Write from the address you sign in with if you
        can, and say what you were doing, which trip it was and what you saw. A screenshot helps.
      </p>

      <h2>I can&apos;t sign in</h2>
      <p>
        You sign in with Google or Apple, so there is no separate password to reset. Use the same
        one you signed up with. If you are told that your account isn&apos;t approved or
        isn&apos;t on the allowlist, or that sign-ups are full, email us.
      </p>

      <h2>When do prices update?</h2>
      <p>
        Once a day, and when you choose <strong>Refresh</strong> on a trip. You can refresh a trip
        about every 30 minutes, up to a daily limit. If a daily check fails, we try again later
        that day and keep showing the last price we found. Paused trips, and trips whose dates have
        passed, are not checked each day.
      </p>

      <h2>Why is the seller&apos;s price different?</h2>
      <p>
        Prices come from Google Flights and Google Hotels, and they can change within minutes of a
        check. The price on the seller&apos;s site is the one you would pay. Flight prices
        also leave out basic fares and travel agencies unless you ask for them, so you may see a
        cheaper fare elsewhere. To include them, open the trip&apos;s <strong>Actions</strong> in
        your trip list, choose <strong>Edit</strong>, and turn on{" "}
        <strong>Include basic fares</strong> or <strong>Include travel agencies</strong> in the
        flight preferences.
      </p>

      <h2>I didn&apos;t get a price alert</h2>
      <ul>
        <li>Open the trip and check that it has a price alert, and what price it waits for.</li>
        <li>
          In <strong>Settings</strong>, check that <strong>Email notifications</strong> are on.
          Alerts arrive in one email a day, so look in your spam folder too.
        </li>
        <li>
          For alerts on an iPhone, turn on <strong>Push notifications</strong> in the app&apos;s
          Settings and allow notifications when the phone asks.
        </li>
        <li>
          After an alert at a price you set, you hear again only if the price falls further, or
          goes back above your price and then drops again. This also
          counts an alert that came up while your notifications were off. Changing the alert price
          starts it fresh.
        </li>
      </ul>

      <h2>How do I subscribe?</h2>
      <p>
        On the website or in the iPhone app. Sign in, and if your account needs a subscription, the
        next screen shows the price and the day of the first payment before you agree to anything.
        On the website you pay on Stripe&apos;s page. In the iPhone app you pay with your Apple
        account. The website doesn&apos;t sell in every country yet, and the Android app
        doesn&apos;t sell subscriptions.
      </p>
      <p>
        If you get a free trial, you add a way to pay when it starts, and the first payment is taken
        when it ends. With Apple that can be up to 24 hours earlier. Without a trial, you pay for the
        first month right away. One subscription works on the website and in the app, so subscribe in
        only one of them, and sign in the same way on both.
      </p>

      <h2>How do I change or cancel my subscription?</h2>
      <p>
        Where you bought it. In <strong>Settings</strong>, <strong>Manage subscription</strong> opens the right page:
        ours for one bought on the website, Apple&apos;s for one bought in the iPhone app. If you
        cancel, it runs until the day you have paid for, or until your free trial ends. With
        Apple, cancel at least 24 hours before that day, or the next payment is still taken. Your
        trips and their price history are saved for when you come back.
      </p>

      <h2>Can I get my money back?</h2>
      <p>
        Ask whoever took the payment. For a subscription bought on the website, that is Link, the
        name on your statement. For one bought in the iPhone app,{" "}
        <a href="https://reportaproblem.apple.com">ask Apple</a>. If you get stuck, email us.
      </p>
      <p>
        In the EU and the UK you can also withdraw within 14 days of subscribing, and again within
        14 days of your first payment. On the website, use{" "}
        <strong>Withdraw from contract here</strong> in Settings: access ends right away and you
        get that payment back in full. With Apple, open Purchase History in your Apple account.
      </p>

      <h2>I paid, but the app is still locked</h2>
      <p>
        Sign in the same way as when you subscribed. Then choose <strong>Check again</strong> on
        the website, or <strong>Restore purchase</strong> in the iPhone app. If your last payment
        failed, the app stays locked until it is paid, and shows where to fix it. If it stays
        locked after that, email us.
      </p>

      <h2>Why can&apos;t I subscribe on the website?</h2>
      <p>
        The website sells subscriptions only in some countries so far, because each has its own tax
        and consumer rules. A subscription you already have works everywhere.
      </p>

      <h2>Can I book, change or cancel a booking here?</h2>
      <p>
        No. Vacation Price Tracker watches prices, and <strong>Book</strong> lists who
        sells what you picked. Each one opens the seller&apos;s own site. For a change, a cancellation or a refund, contact the airline,
        hotel or agency you booked with.
      </p>

      <h2>How do I delete my account?</h2>
      <p>
        Open <strong>Settings</strong> and choose <strong>Delete account</strong>.{" "}
        <Link href="/account-deletion">How account deletion works</Link> lists what is removed and
        what is kept. The <Link href="/privacy">privacy policy</Link> covers everything we collect.
      </p>
    </article>
  );
}
