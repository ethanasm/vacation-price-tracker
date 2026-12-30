import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_LAST_UPDATED, legalContactEmail } from "../../../lib/legal";
import styles from "../legal.module.css";

export const metadata: Metadata = {
  title: "Privacy · Vacation Price Tracker",
  description: "What Vacation Price Tracker collects, who receives it, and how to delete it.",
};

// Read LEGAL_CONTACT_EMAIL per request instead of baking it in at build time.
export const dynamic = "force-dynamic";

// Every statement below describes what the code does today. Keep it that way:
// a new outside service, or a new kind of data sent to an existing one, is a
// change to this page (and to LEGAL_LAST_UPDATED). Sources: routers/auth.py
// (Google scope, cookies), core/prompts.py (what the chat sends to Groq),
// core/telemetry.py + the clients (Langfuse), core/observability.py (Axiom),
// clients/searchapi.py (search parameters),
// clients/stripe.py, clients/revenuecat.py, services/billing.py (payments),
// worker activities/notifications.py (Resend, Expo push),
// services/account_deletion.py (deletion).
export default function PrivacyPage() {
  const contact = legalContactEmail();

  return (
    <article className={styles.doc}>
      <h1>Privacy policy</h1>
      <p>
        Vacation Price Tracker watches flight and hotel prices for trips you set up and tells you
        when they drop. It is run by an individual developer (&quot;we&quot; below). It collects
        what it needs to do that job, shows no ads, does not sell your data, and lets you delete
        everything from Settings.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Your account.</strong> You sign in with Google or Apple. We ask Google for your basic
          profile (the <code>openid</code>, <code>email</code> and <code>profile</code>{" "}
          permissions), which covers your name, email address and profile picture. We store your
          email address and Google&apos;s ID for your account. We do not store your name or
          picture. Apple gives us its ID for you and your email address, or a private relay address
          if you hide yours, and an encrypted token we use only to end the sign-in when you delete
          your account. We never see your Google or Apple password.
        </li>
        <li>
          <strong>Your trips.</strong> The trips you create: name, airports, dates, number of
          travelers, flight preferences (airlines, cabin, stops, which
          fares to include), hotel preferences (city, rooms,
          star rating, room types, views), your price targets, whether a trip is paused, offers you
          removed, and purchases you mark as bought (price, date and a label).
        </li>
        <li>
          <strong>Price history.</strong> The prices and the flight and hotel results we fetched
          for your trips.
        </li>
        <li>
          <strong>Chat.</strong> Your conversations with the assistant: your messages, its
          replies, and the actions it took for you. We keep up to 20 conversations of up to 100
          messages each; older ones are removed as new ones arrive.
        </li>
        <li>
          <strong>Your subscription, if you have one.</strong> Where you subscribed (the website
          or the iPhone app), when it started and ends, whether it renews, whether a payment
          failed, and the ID the payment service gave it. We never see or store your card number.
        </li>
        <li>
          <strong>Notification settings.</strong> Whether email and push notifications are on.
        </li>
        <li>
          <strong>Push token (mobile app).</strong> If you allow notifications, the app registers
          a push token for the device, along with whether it is an iPhone or an Android phone.
        </li>
        <li>
          <strong>Days you used the app.</strong> The dates on which you opened the website or the
          mobile app while signed in, without times or what you did. We use them to count active
          users.
        </li>
        <li>
          <strong>Sign-in sessions.</strong> A record of each signed-in session so it can be
          renewed or revoked. It expires 30 days after its last use.
        </li>
        <li>
          <strong>Logs.</strong> Technical records of what the service did: event names, your
          account ID, trip IDs, and error details, including errors reported by the website and
          the mobile app. Sign-in and sign-out entries include your email address.
        </li>
      </ul>

      <h2>Where it is stored</h2>
      <p>
        Your account, trips, price history, chat and the days you used the app are stored in a
        PostgreSQL database on a server we run on Google Cloud in the United States. Sign-in sessions and usage counters are kept in a Redis store on the
        same server. All traffic reaches that server through Cloudflare.
      </p>

      <h2>Services that receive your data</h2>
      <p>
        We send data to other services only to make a feature work. Each one handles it under its
        own privacy policy.
      </p>
      <ul>
        <li>
          <strong>Google (sign-in).</strong> Google confirms who you are when you sign in with it.
        </li>
        <li>
          <strong>Apple (sign-in).</strong> Apple does the same when you sign in with Apple.
        </li>
        <li>
          <strong>Groq (AI).</strong> The assistant runs on Groq. Each chat request sends your
          message and the recent conversation, plus background the assistant needs: your email
          address, the date your account was created, and a list of your trips (name, route,
          dates, current price, and what you have bought). When you chat from a trip&apos;s page it
          also gets that trip&apos;s picked hotel, its price verdict and how its price changed this
          week. Results of searches the assistant runs
          are sent back to Groq so it can answer. Groq also writes conversation titles, from your
          first message and the reply, and the summary on the home page, from price figures about
          your trips without their names.
        </li>
        <li>
          <strong>Langfuse (AI debugging).</strong> Each Groq request and response above is
          recorded in Langfuse, including its content, your account ID and the conversation ID, so
          we can debug wrong answers and watch costs. Flight and hotel searches and their results
          are recorded there too.
        </li>
        <li>
          <strong>SearchApi (prices).</strong> SearchApi looks up Google Flights and Google Hotels
          for us. To price a trip we send a search: airports, dates, number of travelers, cabin,
          stops, preferred airlines, whether to leave out basic fares and the flights you picked;
          city, dates, guests and minimum star rating for hotels. Searches come from our server, not your device, and carry no name, email address or account ID.
        </li>
        <li>
          <strong>Sellers, when you book.</strong> We don&apos;t take bookings or payments. A Book
          button opens the seller&apos;s own site in your browser, passing through Google. What you
          do there is between you and them, and we don&apos;t hear whether you booked unless you
          tell us.
        </li>
        <li>
          <strong>Stripe and Link (payments on the website).</strong> If you subscribe on the
          website, you type your payment details on Stripe&apos;s page, not ours. We send Stripe
          your account ID and your email address, unless Apple hides your address. Link, part of Stripe, is the seller.
        </li>
        <li>
          <strong>Apple (payments in the iPhone app).</strong> If you subscribe in the app, Apple
          takes the payment. We don&apos;t see your Apple payment details.
        </li>
        <li>
          <strong>RevenueCat (subscriptions).</strong> Tells us whether a subscription bought on
          the website or from Apple is running, so that one works in both places. It receives your
          account ID and the purchase, and, from the iPhone app&apos;s subscribe screen, basic
          details about the phone such as its model, iOS version and country, and the identifier
          Apple gives our app on that phone. It does not receive your trips.
        </li>
        <li>
          <strong>Resend (email).</strong> Sends price alerts to your email address. The email
          contains your trip names and prices. Every email has an unsubscribe link.
        </li>
        <li>
          <strong>Expo, Apple and Google (push notifications).</strong> A push notification goes
          through Expo&apos;s push service and then Apple or Google to reach your phone. They
          receive your push token and the notification text, which names the trip and its price.
        </li>
        <li>
          <strong>Expo (app updates).</strong> The mobile app checks Expo&apos;s update service
          for a newer version when it starts.
        </li>
        <li>
          <strong>Axiom (logs).</strong> The logs described above are sent to Axiom.
        </li>
        <li>
          <strong>Google Cloud (hosting).</strong> Runs the server that holds everything listed
          under &ldquo;Where it is stored&rdquo;, and its backups.
        </li>
        <li>
          <strong>Cloudflare.</strong> Carries all traffic to the service, so it sees your IP
          address and the requests you make.
        </li>
        <li>
          <strong>Image hosts.</strong> Airline logos load from Kiwi.com&apos;s image server and
          hotel photos load from the hotel search provider&apos;s image servers, straight from
          your browser or phone. Those servers see your IP address.
        </li>
      </ul>

      <h2>Cookies and device storage</h2>
      <ul>
        <li>
          <strong>Sign-in cookies.</strong> <code>access_token_cookie</code> (15 minutes) and{" "}
          <code>refresh_token_cookie</code> (30 days) keep you signed in.
        </li>
        <li>
          <strong>Security cookies.</strong> <code>csrf_token</code> protects the forms you
          submit. <code>vpt_oauth_session</code> exists for up to 10 minutes while you sign in
          with Google, <code>vpt_apple_state</code> while you sign in with Apple, and{" "}
          <code>vpt_new_sign_in</code> while we ask whether to create an account.
        </li>
        <li>
          <strong>Preferences.</strong> Your browser remembers the light or dark theme you chose
          and whether the chat panel is open.
        </li>
        <li>
          <strong>Mobile app.</strong> Your sign-in session is kept in the phone&apos;s secure
          storage.
        </li>
      </ul>
      <p>
        There are no advertising or analytics cookies. Cloudflare may set its own cookies to
        protect the site from abuse.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          <strong>Account, trips, price history and chat.</strong> Until you delete the trip or
          your account. Chat is also trimmed as described above.
        </li>
        <li>
          <strong>Days you used the app.</strong> Until you delete your account.
        </li>
        <li>
          <strong>Used free trials.</strong> A scrambled code made from your Google or Apple ID,
          kept after your account is deleted so that a free trial is given once. It can&apos;t be
          turned back into your ID or your email address, and is stored with nothing but the date the trial started.
        </li>
        <li>
          <strong>Sign-in sessions.</strong> 30 days after last use, or until you sign out.
        </li>
        <li>
          <strong>Logs.</strong> 30 days in Axiom. The server also keeps a small rolling copy
          of recent logs, which is overwritten as new entries arrive.
        </li>
        <li>
          <strong>Database backups.</strong> Nightly copies on the server and in a private Google
          Cloud storage bucket. Each is deleted within 30 days.
        </li>
        <li>
          <strong>AI request records in Langfuse.</strong> Kept until we delete them. They are
          not removed automatically when you delete your account; see{" "}
          <Link href="/account-deletion">how account deletion works</Link>.
        </li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>
          <strong>Delete a trip.</strong> Deleting a trip removes it and its price history.
        </li>
        <li>
          <strong>Turn off notifications.</strong> Switch off email in Settings or use the
          unsubscribe link in any email. Turn off push notifications in your phone&apos;s
          settings.
        </li>
        <li>
          <strong>Delete your account.</strong> Settings, then Delete account, on the website or
          in the mobile app. <Link href="/account-deletion">How account deletion works</Link>{" "}
          lists what is removed and what is kept.
        </li>
        <li>
          <strong>Get a copy, or fix something.</strong> Email the address below and we will send
          you the data tied to your account or correct it.
        </li>
      </ul>

      <h2>Children</h2>
      <p>The service is not meant for children under 13, and we do not knowingly collect their data.</p>

      <h2>Changes</h2>
      <p>When this policy changes we update this page and the date below.</p>

      <h2>Contact</h2>
      <p>
        Questions or privacy requests: <a href={`mailto:${contact}`}>{contact}</a>.
      </p>
      <p className={styles.updated}>Last updated: {LEGAL_LAST_UPDATED}</p>
    </article>
  );
}
