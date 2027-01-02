import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_LAST_UPDATED, OPERATOR_NAME, legalContactEmail, legalRepresentative } from "../../../lib/legal";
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
// services/trip_drafts.py, lib/trip-form-store.ts and the app's form-store.ts (untracked trips),
// services/account_deletion.py (deletion). "Tracking across other sites and
// apps" holds only while no ad, social or cross-site analytics code is added to
// either client, and RevenueCat's ad attribution stays off. The web app's CSP
// blocks such scripts; nothing blocks them in the mobile app.
export default function PrivacyPage() {
  const contact = legalContactEmail();
  const representative = legalRepresentative();

  return (
    <article className={styles.doc}>
      <h1>Privacy policy</h1>
      <p>
        Vacation Price Tracker watches flight and hotel prices for trips you set up and tells you
        when they drop. It is run by {OPERATOR_NAME}, an individual developer in the United States
        (&quot;we&quot; below). It collects
        what it needs to do that job, shows no ads and does not sell your data. You can delete your
        account from Settings, and <Link href="/account-deletion">this page</Link> lists the few
        things that are kept.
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
          removed, and purchases you mark as bought (price, date
          and a label). For a booked hotel, also the free cancellation deadline you enter (day, time
          and time zone) and whether you want reminders of it. Also any costs you add yourself, such as a
          train or a transfer (a label and an amount).
        </li>
        <li>
          <strong>Trips you price but don&apos;t track.</strong> When you ask for prices on a new trip,
          we save its details, the prices and your picks, so you can review them on any device before
          you decide to track it.
        </li>
        <li>
          <strong>Price history.</strong> The prices and the flight and hotel results we fetched
          for your trips.
        </li>
        <li>
          <strong>Date comparisons.</strong> If you compare travel dates: the airports, dates,
          travelers and preferences you searched with, and the prices we found.
        </li>
        <li>
          <strong>Chat.</strong> Your conversations with the assistant: your messages, its
          replies, and the actions it took for you. We keep up to 20 conversations of up to 100
          messages each; older ones are removed as new ones arrive.
        </li>
        <li>
          <strong>Your subscription, if you have one.</strong> Where you subscribed (the website
          or the iPhone app), when it started and ends, whether it renews, whether a payment
          failed, and the ID the payment service gave it. For one bought on the website, also the
          currency and the country of your billing address, which decide your price and your right
          to withdraw. We never see or store your card number.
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
          the mobile app. They record each sign-in, whether it was with Google or Apple, and
          whether the account is a customer&apos;s or a free or test account of ours. We use them to
          see how much the service is used.
        </li>
      </ul>

      <h2>Why we use it</h2>
      <p>
        If you are in the EU or the UK, the law asks for a reason for each use. These are ours.
      </p>
      <ul>
        <li>
          <strong>To give you the service you signed up for</strong> (a contract with you). Your
          account, sign-in sessions, trips, price history, email alerts and subscription.
        </li>
        <li>
          <strong>Because you allowed it</strong> (consent). The AI assistant and the AI summary of
          your trips, with the records of AI requests, and push notifications. You can take that
          back at any time: AI in Settings, notifications in your phone&apos;s settings.
        </li>
        <li>
          <strong>To run the service safely and at a cost we can carry</strong> (legitimate
          interests). Logs, the days you used the app, counting visitors, the check that a
          free trial is used once, backups, and Cloudflare&apos;s protection against abuse. You can
          object to these.
        </li>
      </ul>
      <p>
        You don&apos;t have to give us any of this, but without a sign-in and a trip there is
        nothing for us to track. No decision with a legal or similarly serious effect on you is
        made by a computer alone.
      </p>

      <h2>Where it is stored</h2>
      <p>
        Your account, trips, price history, chat and the days you used the app are stored in a
        PostgreSQL database on a server we run on Google Cloud in the United States. Sign-in sessions and usage counters are kept in a Redis store on the
        same server. All traffic reaches that server through Cloudflare.
      </p>
      <p>
        So if you live elsewhere, your data goes to the United States, where the law may protect it
        less than at home. The companies below that handle it for us are bound by data terms that
        include the EU&apos;s standard contractual clauses and the UK&apos;s version of them, or by
        the EU-US Data Privacy Framework and its UK extension. Email us and we will tell you which
        applies to a company, and send you a copy.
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
          <strong>Groq (AI).</strong> Only if you allow it. We ask before anything is sent to Groq
          or Langfuse, the app works without it, and you can turn it off in Settings. The assistant
          runs on Groq. Each chat request sends your
          message and the recent conversation, plus background the assistant needs: the date your account was created, and a list of your trips (name, route,
          dates, current price, and what you have bought). When you chat from a trip&apos;s page it
          also gets that trip&apos;s picked hotel, its price verdict and how its price changed this
          week. The assistant can also open one of your trips in full: travelers, flight and hotel
          preferences, picked flights and hotels, prices and your price alert. What it opens, and the
          results of searches it runs, are sent back to Groq so it can answer. Groq also writes conversation titles, from your
          first message and the reply, and the summary on the home page, from price figures about
          your trips without their names. Groq&apos;s terms let it use what we send only to run its
          service for us, never to train AI models, and require it to protect the data. It does not
          keep requests, except for up to 30 days when it looks into a fault or suspected abuse.
        </li>
        <li>
          <strong>Langfuse (AI debugging).</strong> Each Groq request and response above is
          recorded in Langfuse, including its content, your account ID and the conversation ID, so
          we can debug wrong answers and watch costs. The trips the assistant opens, and flight and hotel searches with their results,
          are recorded there too. Records carry no email address, unless you type one. Langfuse
          does not train AI models on them.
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
          account ID and the purchase, which for the website it reads from our Stripe account, and, when you open the iPhone app&apos;s subscribe
          screen or restore a purchase in its settings, basic details about the phone such as its model, iOS version and country, and the identifier
          Apple gives our app on that phone. It does not receive your trips.
        </li>
        <li>
          <strong>Resend (email).</strong> Sends price alerts, and the reminders you ask for, to your
          email address. The email contains your trip names and prices, or the hotel and its
          cancellation deadline, and an unsubscribe link. If you withdraw from a
          subscription, Resend also sends the email that confirms it.
        </li>
        <li>
          <strong>Expo, Apple and Google (push notifications).</strong> A push notification goes
          through Expo&apos;s push service and then Apple or Google to reach your phone. They
          receive your push token and the notification text, which names the trip and its price,
          or the hotel and its cancellation deadline.
          To set this up, the app also sends Expo a random ID made for the app on that phone.
        </li>
        <li>
          <strong>Expo (app updates).</strong> The mobile app checks Expo&apos;s update service
          for a newer version when it starts. That check sends another random ID made for the app on
          that phone, which version and update it runs, and whether it is an iPhone or an Android
          phone. If an error stopped the app while it was starting, the next check also sends the
          error message, once and cut to 1,024 characters. If an update failed to start, it sends
          that update&apos;s ID.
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
          address and the requests you make. We use its records to count how many different
          people open our front page. For that count we tell visitors apart by IP address and
          browser, and keep only the totals.
        </li>
        <li>
          <strong>Logo.dev (airline logos).</strong> Airline logos load from Logo.dev&apos;s
          image server, straight from your browser or phone. That server sees your IP address and
          which airlines&apos; logos you load.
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
          with Google, and <code>vpt_apple_state</code> while you sign in with Apple.
        </li>
        <li>
          <strong>Preferences.</strong> Your browser remembers the light or dark theme you chose
          and whether the chat panel is open.
        </li>
        <li>
          <strong>A new trip you haven&apos;t finished.</strong> Your browser keeps what you filled in
          on the new trip form until you price it, discard it or sign out, so you can pick it up
          later. It isn&apos;t sent to us until you ask for prices.
        </li>
        <li>
          <strong>Coming from Pinpoints.</strong> If a Pinpoints link brought you here, the browser
          tab remembers whether it was from the iPhone app until you close it, so we don&apos;t offer
          a website subscription there. It can also keep the trip in the link, such as its airports and
          month, until you use or discard it or close the tab. After 30 minutes it can&apos;t be used.
          If you make it a trip here, your browser keeps the address of the Pinpoints map it came from
          until you sign out, so the trip&apos;s page can take you back. It isn&apos;t sent to us.
        </li>
        <li>
          <strong>Mobile app.</strong> Your sign-in session is kept in the phone&apos;s secure
          storage, and so are a new trip you haven&apos;t finished, until you price it, discard it or
          sign out, and a trip from a Pinpoints link, until you use or discard it. If that becomes a
          trip here, the address of its Pinpoints map is kept until you sign out. The phone also
          remembers the light or dark look you chose.
        </li>
      </ul>
      <p>
        There are no advertising or analytics cookies. Cloudflare may set its own cookies to
        protect the site from abuse.
      </p>

      <h2>Tracking across other sites and apps</h2>
      <p>
        We don&apos;t follow you across other companies&apos; websites or apps, and we don&apos;t
        buy data about you. Other companies tell us only what a feature here needs, such as your
        sign-in, your subscription, and whether your phone can still get notifications. We also
        don&apos;t let other companies follow you across sites from here: our website and mobile
        app contain no advertising or social network code, and no code that follows you from one
        site or app to another.
      </p>
      <p>
        That covers our own pages. Once a link or button takes you to another site, such as a
        seller, Google or Stripe, that site&apos;s privacy policy applies, and it may track you.
      </p>
      <p>
        Some browsers can send a Do Not Track or Global Privacy Control signal. There is no such
        tracking here to turn off, so the service works the same with or without one.
      </p>

      <h2>How long we keep it</h2>
      <ul>
        <li>
          <strong>Account, trips, price history and chat.</strong> Until you delete the trip or
          your account. Chat is also trimmed as described above.
        </li>
        <li>
          <strong>Trips you price but don&apos;t track.</strong> You have a day from pricing one to
          track it. We keep it for a week after that, so a review you left open can be priced again,
          and delete it at the next daily cleanup, or sooner if you discard it or price another trip.
          One that came from a Pinpoints link has 30 minutes from opening the link, and goes at the
          next daily cleanup. For about a week we also keep a record that you asked for prices and
          when, without the trip&apos;s details, so a repeated request doesn&apos;t make a second trip.
        </li>
        <li>
          <strong>Date comparisons.</strong> You can open one for a day. What you searched for and
          the prices found are then deleted at the next daily cleanup, so within about two days.
          For up to 70 days more we keep only that a comparison was made and when, to count what
          your plan includes.
        </li>
        <li>
          <strong>Days you used the app, and your subscription record.</strong> Until you delete
          your account. RevenueCat&apos;s record of you usually goes within a day after that.
          Stripe, Link and Apple keep their own records of payments you made, as the law requires.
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
          <strong>AI request records in Langfuse.</strong> Deleted after about three weeks, or
          within about a day of deleting your account.
        </li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>
          <strong>Delete a trip.</strong> Deleting a trip removes it and its price history.
        </li>
        <li>
          <strong>Turn off AI.</strong> Settings, then AI assistant. From then on nothing goes to
          Groq or Langfuse, except that a reply already being written finishes its current step. Your conversations stay in your account until you delete them, and the
          records in Langfuse go within about three weeks.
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
          you the data tied to your account, in a file other software can read, or correct it.
        </li>
        <li>
          <strong>Object, or ask us to pause.</strong> Email us to object to a use listed under
          &ldquo;Why we use it&rdquo;, or to ask us to stop using your data while a question about
          it is open.
        </li>
        <li>
          <strong>Complain.</strong> Please tell us first, so we can fix it. In the EU you can also
          complain to{" "}
          <a href="https://www.edpb.europa.eu/about-edpb/our-members_en">
            your country&apos;s data protection authority
          </a>
          , and in the UK to the{" "}
          <a href="https://ico.org.uk/make-a-complaint/">Information Commissioner&apos;s Office</a>.
        </li>
      </ul>
      <p>
        We answer within a month and don&apos;t charge for it. These choices are open to everyone,
        wherever you live.
      </p>

      <h2>Children</h2>
      <p>The service is not meant for children under 13, and we do not knowingly collect their data.</p>

      <h2>Changes</h2>
      <p>When this policy changes we update this page and the date below.</p>

      <h2>Contact</h2>
      <p>
        Questions or privacy requests: <a href={`mailto:${contact}`}>{contact}</a>.
      </p>
      {representative ? (
        <p>In the EU and the UK you can also write to our representative: {representative}.</p>
      ) : null}
      <p className={styles.updated}>Last updated: {LEGAL_LAST_UPDATED}</p>
    </article>
  );
}
