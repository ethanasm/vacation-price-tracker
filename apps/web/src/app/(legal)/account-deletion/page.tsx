import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_LAST_UPDATED, legalContactEmail } from "../../../lib/legal";
import { APPLE_SUBSCRIPTIONS_URL } from "../../../lib/plan";
import styles from "../legal.module.css";

export const metadata: Metadata = {
  title: "Delete your account · Vacation Price Tracker",
  description: "How to permanently delete your Vacation Price Tracker account and its data.",
};

// Read LEGAL_CONTACT_EMAIL per request instead of baking it in at build time.
export const dynamic = "force-dynamic";

// Mirrors DELETE /v1/users/me (apps/api/app/services/account_deletion.py).
// If that service starts or stops deleting something, change this page too.
export default function AccountDeletionPage() {
  const contact = legalContactEmail();

  return (
    <article className={styles.doc}>
      <h1>Delete your account</h1>
      <p>
        You can permanently delete your Vacation Price Tracker account, and the data tied to it,
        at any time. There are two ways.
      </p>

      <h2>In the app</h2>
      <ol>
        <li>Sign in on the website or in the mobile app.</li>
        <li>
          Open <strong>Settings</strong>: from the account menu at the top right on the website,
          or the Settings button at the top of the Trips screen in the mobile app.
        </li>
        <li>
          Scroll to <strong>Delete account</strong> and choose it.
        </li>
        <li>
          Type <code>DELETE</code> to confirm. The deletion runs straight away. There is no
          waiting period and no undo.
        </li>
      </ol>

      <h2>If you have a subscription</h2>
      <ul>
        <li>
          <strong>Bought on the website:</strong> deleting your account cancels it. The time left
          on it is not refunded.
        </li>
        <li>
          <strong>Bought in the iPhone app:</strong> only you can cancel it. Do that first in{" "}
          <a href={APPLE_SUBSCRIPTIONS_URL}>your Apple subscriptions</a>, or Apple keeps charging
          you.
        </li>
      </ul>

      <h2>By email</h2>
      <p>
        If you cannot sign in, email <a href={`mailto:${contact}`}>{contact}</a> from the address
        you use with Vacation Price Tracker and ask us to delete your account. We act on requests
        within 30 days.
      </p>

      <h2>What is deleted</h2>
      <p>These are removed from our database immediately, in one step:</p>
      <ul>
        <li>
          <strong>Your account.</strong> Your email address and Google&apos;s or Apple&apos;s ID for your
          account. If you signed in with Apple, we also tell Apple to end that sign-in.
        </li>
        <li>
          <strong>Your trips.</strong> Every trip, with its flight and hotel preferences, price
          targets, removed offers, purchases you marked as bought, costs you added, and hotel
          cancellation deadlines with their reminders. A trip you priced but didn&apos;t track goes too.
        </li>
        <li>
          <strong>Date comparisons.</strong> What you searched for, the prices found, and the record
          that you made one.
        </li>
        <li>
          <strong>Price history.</strong> Every price and search result saved for your trips.
        </li>
        <li>
          <strong>Chat.</strong> Every conversation with the assistant.
        </li>
        <li>
          <strong>Notifications.</strong> Your notification settings, the push tokens for your
          devices, and the record of alerts queued or sent.
        </li>
        <li>
          <strong>Days you used the app.</strong> The list of dates we use to count active users.
        </li>
        <li>
          <strong>Your subscription record.</strong> Our copy of what you subscribed to and until when.
        </li>
        <li>
          <strong>Sign-in sessions.</strong> You are signed out everywhere, on every device.
        </li>
      </ul>
      <p>
        Price checks that are running for your trips are stopped, and no further checks, emails
        or notifications are sent. If you sign in the same way later, you start
        again with a new, empty account.
      </p>

      <h2>What is kept, and for how long</h2>
      <ul>
        <li>
          <strong>Database backups.</strong> Nightly backups made before you deleted your account
          still contain your data. Each backup is deleted 30 days after it was made.
        </li>
        <li>
          <strong>Logs.</strong> Log entries from before the deletion can still show your account
          ID. Logs are deleted from
          Axiom after 30 days, and the small rolling copy on the server is overwritten as new
          entries arrive.
        </li>
        <li>
          <strong>AI request records.</strong> Records of your chat requests in Langfuse, our AI
          debugging tool, are deleted within about a day. Until then they show your account ID
          and what you typed.
        </li>
        <li>
          <strong>RevenueCat&apos;s record.</strong> RevenueCat keeps track of subscriptions for us.
          We ask it to delete what it has about you, which is usually done within a day.
        </li>
        <li>
          <strong>A used free trial.</strong> If you had one, a scrambled code made from your Google
          or Apple ID and the date it started, so that a trial is given once. It can&apos;t be turned
          back into your ID or your email address.
        </li>
        <li>
          <strong>Payment records.</strong> Stripe, Link and Apple keep their records of payments
          you made, as the law requires.
        </li>
        <li>
          <strong>Other services&apos; own records.</strong> Resend keeps its record of emails we
          sent you, and Expo, Apple and Google keep their records of push notifications, under
          their own policies.
        </li>
        <li>
          <strong>Your Google or Apple account.</strong> Deleting your account here does not change your
          Google or Apple account. You can remove Vacation Price Tracker from the list of apps with access
          in your Google or Apple account settings.
        </li>
      </ul>
      <p>
        A new trip you left unfinished in another browser or phone stays on that device until you
        sign out there. We never had it. Nothing else is kept. The <Link href="/privacy">privacy policy</Link> describes everything
        the service collects.
      </p>

      <h2>Contact</h2>
      <p>
        Questions, or trouble deleting your account: <a href={`mailto:${contact}`}>{contact}</a>.
      </p>
      <p className={styles.updated}>Last updated: {LEGAL_LAST_UPDATED}</p>
    </article>
  );
}
