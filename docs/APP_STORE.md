# Vacation Price Tracker for iPhone and iPad

What has to be true before the app goes to App Review, and a draft of the store
listing. The app is on TestFlight today, for internal testers. Rules quoted here
were read on December 28, 2026; check them again before submitting. The rest was
brought up to date on December 30, 2026.

## Settled

- **United States only** at launch, in the App Store and on the website (Ethan,
  December 30, 2026). The EU and the UK are a later phase: what is built for them
  stays, and the website refuses real payments from outside the US. Apple's side
  depends on the availability step under App Store Connect below.
- **Version 1.0.0** for the first release. The highest build uploaded is 0.9.0.
- **Store name: Vacation Price Tracker.** The app's record in App Store Connect
  already has it (TestFlight's emails use it).
- **Not offered on Macs or Apple Vision Pro** until somebody has tested the iPhone
  app there.
- **Released by hand.** After approval the app waits until Ethan picks the moment.
- **Free to download, with a subscription inside:** $4.99 a month for up to 3 trips.
  The first 14 days are free, with one trip and payment details up front. Built, and
  switched off until Ethan says go.

## Decide first

These can stop a release, so settle them before the rest.

- [ ] **Rights to show the prices.** Apple's
  [guideline 5.2.2](https://developer.apple.com/app-store/review/guidelines/)
  requires that a third-party service's terms specifically permit the app to use
  and display its content, and Apple can ask for proof. SearchApi's published
  terms do not give that permission (see the table below). Ask SearchApi in writing
  whether a paid app may show its results to the public, and keep the answer. Real
  payments wait for it too. Not known to have been asked yet.
- [ ] **Airline logos.** They come from Logo.dev, whose rules allow a paid app to show
  a logo next to the company it names. It grants no rights to the logos themselves:
  they stay the airlines', and showing one to name the airline rests on US fair use.
  Guideline 5.2.1 bars protected material used without permission, so if Apple
  objects, show the plain airline codes the app already falls back to. Logo.dev's free
  plan needs the "Logos provided by Logo.dev" link, which is in the website's footer.
  Left to do: submit the website's address in
  [Logo.dev's dashboard](https://www.logo.dev/dashboard/settings/billing?section=attribution#attribution).
- [ ] **Who can sign up.** Sign-in is limited to an allowlist
  (`AUTH_ALLOWED_EMAILS`), so a member of the public who installs the app is
  turned away. **So is a reviewer who tries their own Apple or Google account** instead
  of the demo one, and Apple could reject the app for it, so sign-in has to be open to
  anyone, in the app too, before the app is submitted. Decide on open sign-up and whether new accounts wait for approval
  (`SIGNUP_REQUIRES_APPROVAL`). The account cap (`MAX_USERS`) is settled at 25
  (December 28, 2026).

## Outside data and pictures

What the app shows that somebody else made. Apple's [Content
Rights](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information)
question asks whether the app contains, shows or accesses third-party content, and
whether it has the rights to it. VPT's answer to the first part is yes. The second
can be yes only once every row not marked Allowed is settled. Terms were read on
December 30, 2026, some from stored copies (Google's was from October 27). This is a
reading, not legal advice.

| Source | What the app shows | What its terms say about public use |
| --- | --- | --- |
| [SearchApi](https://www.searchapi.io/legal/terms) | Every flight, hotel, price, seller name and hotel star rating. The assistant can also mention review scores and amenities | No permission found. Reselling, redistributing or offering the service to a third party needs its written consent, and the customer answers for rights in the data. Contact: support@searchapi.io |
| [Google](https://policies.google.com/terms) Flights and Hotels, where SearchApi gets those results | The same data, plus the usual price range and price history on the flight chart. VPT has no agreement with Google | No permission found. Other people's content needs their permission or a legal exception, and automated access against a site's machine-readable instructions is barred. Terms specific to Flights and Hotels: not checked |
| [Logo.dev](https://www.logo.dev/docs/platform/third-party-logos) | Airline logos, from its image server | Its service: allowed in a paid app, with a link to it on the free plan. The logos: no rights granted, they belong to the airlines |
| Skiplagged and Kiwi.com, the price sources before December 30, 2026 | Older prices on trips made before then, named in the chart ("via Kiwi") | Not allowed by either company's terms when they were read on December 29, 2026. New accounts never see these. Keep such trips out of the reviewer's account and the screenshots |
| Airlines | Their names and logos | Not checked, airline by airline |
| Hotels, airlines and travel agencies in the Book step | Their names, fares, and links to their own sites | Not checked, seller by seller |
| [OurAirports](https://ourairports.com/data/) | Airport names, cities and codes, stored in the app | Allowed. Public domain, credit welcome but not required |
| [Groq](https://console.groq.com/docs/legal/services-agreement) | The assistant's replies and the home page summary | Allowed by its agreement: outputs belong to the customer, and may reach end users through the customer's app. The terms of the model itself: not checked |
| [Google](https://developers.google.com/identity/branding-guidelines) sign-in logo | The sign-in button | Allowed on a sign-in button that follows its branding rules |
| Apple sign-in logo | The sign-in button | Not checked |

- **No photos are shown at all,** so no Google or Wikimedia photo credits are missing.
  The app draws a placeholder for every hotel, and the search results' photos are not
  saved. If photos are ever added, they need a row here, a line in the privacy policy
  and their credit in the app first.
- Fonts, icons and code are in [NOTICE.md](../NOTICE.md) and their packages.

## Build before submitting

- [ ] **Decide whether multi-city trips are in the App Store version.** They were
  left out on December 28, 2026 because ITA Matrix was for personal use only.
  SearchApi prices them now, like every other trip, so that reason is gone. The
  question about rights to the prices covers them too. Ethan has not decided.
- [x] **Sign in with Apple.** Live on the website and in 0.9.0 on TestFlight, with
  token revocation on account deletion. Trying it on a real iPhone is in the list
  below.
  [Guideline 4.8](https://developer.apple.com/app-store/review/guidelines/)
  requires a second login service that collects only name and email, lets people
  hide their email and does not track them for ads. Sign in with Apple meets it.
- [ ] **Subscriptions on.** Payment through Apple and through Stripe is built and off.
  The website's payments passed their tests with fake cards. Left: a test purchase
  on an iPhone, the live Stripe and RevenueCat setup, SearchApi's permission, and
  Ethan's go-ahead. The first subscription has to be sent to App Review together with
  a new app version.
- [ ] **Terms link in the listing.** Apple expects an app with a renewing subscription
  to link its terms of use and privacy policy in the listing as well as in the app.
  The description below has both links. Decide whether VPT's terms also go in as the
  custom license agreement in App Store Connect.
- [ ] **Permission before AI chat.** [Guideline
  5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/) requires
  explicit permission before personal data goes to third-party AI, and naming who
  receives it. The assistant sends Groq the message, the recent conversation, the
  account's creation date, the trips with what was bought, and search results.
  Langfuse records all of that. The home page summary also goes to Groq. The privacy
  policy has the full list. Ask before the first use of either, and keep both
  working or hidden when the answer is no.
- [ ] **Reviewer access: built, and switched off.** Guideline 2.1(a) asks for a working
  demo account when an app has a login. The app has its own sign-in for App Review, with
  a username and password, that shows only while the server has it on. It opens two
  accounts, because a free one never sees the subscribe screen: `reviewer` has example
  trips, and `reviewer-subscribe` has to subscribe first. Left: a build with this
  sign-in in it, and [switching it on](#switch-the-reviewers-sign-in-on).
- [ ] **Ship from the `production` channel.** `mobile-deploy.yml` builds with the
  `preview-store` profile, whose channel is `preview`, and publishes an update to
  that channel after each JavaScript-only merge. An App Store build made that way
  would take every merge without a release. Use the `production` profile, which
  has its own channel, and add a deliberate step for publishing to it.
- [x] **A support page.** App Store Connect requires a Support URL, and guideline
  1.5 wants an easy way to reach you there. `/support` has the contact address and
  answers to common questions, opens signed out, and is linked from both sign-in
  screens and from Settings on both surfaces. It covers cancelling, refunds
  and payment problems.
- [x] **Legal links before sign-in.** The app's sign-in screen links to Support,
  Privacy and Terms, as the website does.
- [ ] **Price alerts on.** The listing promises them. Both flags are on in
  production, and a real price drop sent an email on December 30, 2026. No phone has
  registered for push yet. Turn on Push notifications in the app's Settings and
  confirm that a real price drop reaches a real iPhone.

## Privacy and legal

- [x] Legal contact email and governing law are set in production. The live
  [privacy](https://vacation-price-tracker.ethanasm.me/privacy) and
  [terms](https://vacation-price-tracker.ethanasm.me/terms) pages show real values
  (checked December 29, 2026).
- [x] The contact is an address on the app's own domain, not a personal one. The
  live pages show it (checked December 30, 2026).
- [x] The privacy policy and terms name the price sources, SearchApi included.
- [ ] Read the privacy, terms and account deletion pages in full, against what the
  release build does. Decide whether to keep the promise of 30-day answers to
  deletion emails.
- [ ] Complete [App
  Privacy](https://developer.apple.com/app-store/app-privacy-details/) in App Store
  Connect. Expect to declare email address, user ID, device ID (the push token),
  purchases, chat messages, trips and searches, the days the app was used, the basic
  device details RevenueCat gets, and error logs, all linked to the account and none
  used for tracking. Keep it the same as the privacy policy.
- [ ] Check the privacy manifest in the built app. The repo sets none of its own
  (`ios.privacyManifests`), so it holds only what Expo and its libraries declare.
- [ ] Answer the [age rating](https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating/)
  questions, including those about AI chat. The privacy policy says the service is
  not for children under 13.
- [ ] Check the [trader status](https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/)
  answer. Apple wants one even from apps not offered in the EU. Check it again before
  selling there.

## Check on a real iPhone

Use the release candidate from TestFlight.

- [ ] Sign in with Google and with Apple, sign out and sign back in. Delete an account
  from Settings and confirm it is gone.
- [ ] Buy the subscription with an Apple test account, restore it, and cancel it. Then
  delete an account whose Apple subscription is still running.
- [ ] Create a one-way and a round trip, pick flights, mark one as bought, and
  delete the trip.
- [ ] Allow and refuse notifications. With them allowed, tap a price alert from a
  cold start and confirm it opens the right trip.
- [ ] Open Privacy, Terms and Support from the app.
- [ ] Try it offline, with the server down, and with the assistant turned off.
- [ ] VoiceOver, large text, and light and dark.
- [ ] iPad, in both orientations. The app supports iPad, so Apple reviews it there.
  Set `supportsTablet` to false instead if iPad is not ready.
- [ ] iPhone Duo, folded and unfolded.
- [ ] The server is up for the whole review. An outage during review is a
  rejection.

## App Store Connect

- [ ] Check the store name still reads Vacation Price Tracker. The app shows as
  "Price Tracker" on the Home Screen; Apple wants the two names to be similar.
- [ ] Pricing and Availability: United States only, for the app and for the
  subscription, which was created for 29 countries.
- [ ] Pricing and Availability: under
  [iPhone and iPad Apps on Apple Silicon Mac](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/manage-availability-of-iphone-and-ipad-apps-on-macs-with-apple-silicon),
  untick "Make this app available".
- [ ] Pricing and Availability: turn off
  [Apple Vision Pro](https://www.developer.apple.com/help/app-store-connect/manage-your-apps-availability/manage-availability-of-iphone-and-ipad-apps-on-apple-vision-pro)
  too. It is on by default.
- [ ] Set the version's
  [release option](https://www.developer.apple.com/help/app-store-connect/manage-your-apps-availability/select-an-app-store-version-release-option)
  to "Manually release this version".
- [ ] Content Rights: answer from [the table above](#outside-data-and-pictures), once
  its open rows are settled.
- [ ] Build with the iOS 27 SDK. It is
  [reported as required](https://www.macobserver.com/news/april-2027-sdk-requirement-five-platforms/)
  for uploads from April 2027. Confirm on Apple's
  [requirements page](https://developer.apple.com/news/upcoming-requirements/).
- [ ] Screenshots at the [required sizes](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/):
  one iPhone set (1206 x 2622) and one 13-inch iPad set (2064 x 2752). Apps built
  with the iOS 27.1 SDK or later also need iPhone Duo shots from April 2027.
- [ ] Bundle ID `me.ethanasm.vacation-price-tracker`, signing, icon and price
  (free, with the subscription inside). Selling it needs the Paid Apps agreement.
- [x] Encryption declaration. The app declares no non-exempt encryption
  (`usesNonExemptEncryption: false`). Recheck it if dependencies change.
- [ ] App Review contact name, email and phone number.
- [ ] Set the version to 1.0.0 in `apps/mobile/app.config.ts` in its own PR, after
  the `production` channel work above, because merging it starts a release build.
  The workflow keeps a hand-set version for that build only, so use `bump: none`
  for any later 1.0.0 build. See [mobile CI/CD](mobile-cicd.md).
- [ ] Submit for review separately, after everything above.

## Store listing draft

| Field | Value |
| --- | --- |
| Name | Vacation Price Tracker |
| Subtitle | Flight and hotel price alerts |
| Category | Travel |
| Price | Free, with a subscription inside |
| Availability | United States only. Not on Macs or Apple Vision Pro |
| Keywords | airfare,fare,cheap,trip,planner,travel,deal,drop,airline,booking,round trip |
| Support URL | https://vacation-price-tracker.ethanasm.me/support |
| Privacy policy | https://vacation-price-tracker.ethanasm.me/privacy |
| Marketing URL | https://vacation-price-tracker.ethanasm.me/ |
| Copyright | Year, then the legal name of the rights holder |

### Description

Know when your trip gets cheaper. Track the flights and the hotel for a trip
together, and see one total that updates every day.

Choose the flights you want and follow the price of exactly those flights. Each
trip compares today's price with its own history, so you can tell a good price
from an ordinary one. Set a target and get an alert when the total drops below it.

Already booked the flights? Mark them as bought and keep watching the hotel.

Ask the assistant to set up a trip or explain a price.

Try it free for 14 days with one trip. After that it is $4.99 a month for up to 3
trips, renewing every month until you cancel.

Vacation Price Tracker does not sell tickets or rooms. Prices come from outside
sources and can change before you book, so confirm them with the airline, hotel or
seller.

Terms of use: https://vacation-price-tracker.ethanasm.me/terms
Privacy policy: https://vacation-price-tracker.ethanasm.me/privacy

### Screenshots

Lead with a trip that is at its lowest price. Then the trip list, picking a flight,
the price history, a price alert and the assistant. Use made-up trips and no real
account details. Leave out multi-city unless it is in the App Store version.

### Switch the reviewer's sign-in on

Each of these needs Ethan's yes:

- **Switching it on.** It lets two accounts past the sign-in list, and
  `reviewer-subscribe` is one that isn't on the free list.
- **Opening sign-in to anyone,** on the website and in the app, by clearing
  `AUTH_ALLOWED_EMAILS` and `AUTH_ALLOWED_DOMAINS`. The demo accounts work without it. A
  reviewer's own Apple or Google account doesn't, so do it before submitting. Such an
  account is new, so it has to subscribe first, and it takes one of the `MAX_USERS` places.
- **Uploading the build** with this sign-in in it, and **submitting it** to Apple.

Switch it on before submitting and leave it on until the app is approved, then again
for every update.

1. Make a password with `openssl rand -base64 24`. It goes on the server and in App
   Store Connect, never in this repo.
2. Set `REVIEW_SIGN_IN_PASSWORD` in the server's `.env.prod` and recreate the api and
   worker containers.
3. In the app, sign in as `reviewer` once. The example trips get their first real
   price check then, and one every morning after. Do this some days before submitting,
   so that part of the price history is real.
4. Sign in as `reviewer-subscribe` and check that the subscribe screen shows the price.
   Don't buy there.
5. Clear the setting and recreate the containers when the review is over. Both accounts
   are signed out at once.

If a reviewer deletes an account, the next sign-in makes it again.

### Notes for App Review

App Store Connect has one username and one password field: enter `reviewer` and the
password. The second account goes in the notes, with the same password. Check the notes
against the build before submitting, and add how the assistant asks for permission
once that is built.

> **Signing in.** On the sign-in screen, tap "App Review sign-in". Use the username and
> password above. No code is sent and no Google or Apple account is needed. The button
> is there only for review.
>
> **What to open first.** "Example: New York weekend". It shows today's price for the
> flights and the hotel together, the price history, and the price alert. Tap a flight
> to follow its price instead. Earlier prices in the two example trips are sample data,
> so that there is a history to see. New prices are real: they are checked every
> morning, and when you refresh or add a trip.
>
> **The subscription.** This account doesn't need one. To see the subscribe screen and
> buy, sign out in Settings and sign in with the username "reviewer-subscribe" and the
> same password. The app opens after the purchase. If the subscription from an
> earlier test has ended, the screen offers it again.
>
> **What is sold.** The subscription is the only thing sold in the app. It never sells
> flights or hotels: "Book" lists sellers and opens their own websites.
>
> **Deleting the account.** Settings, at the bottom. If you delete a review account, signing
> in again makes a new one.
