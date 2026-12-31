# Vacation Price Tracker for iPhone and iPad

What has to be true before the app goes to App Review, and a draft of the store
listing. The app is on TestFlight today, for internal testers. Rules quoted here
were read on December 28, 2026; check them again before submitting. The rest was
brought up to date on December 31, 2026.

## Settled

- **United States only** at launch, in the App Store and on the website (Ethan,
  December 30, 2026). The EU and the UK are a later phase: what is built for them
  stays, and the website refuses real payments from outside the US. Apple's side
  depends on the availability step under App Store Connect below.
- **Version 1.0.0** for the first release. The highest build uploaded is 0.10.0.
- **Store name: Vacation Price Tracker.** The app's record in App Store Connect
  already has it (TestFlight's emails use it).
- **Not offered on Macs or Apple Vision Pro** until somebody has tested the iPhone
  app there.
- **Multi-city trips are in the first release** (Ethan, December 31, 2026). They had been
  left out while their prices came from ITA Matrix, which was for personal use only.
  SearchApi prices them now, like every other trip. The `multi_city_trips` flag has to
  stay on, or the app can't make one and flights are not priced at all. The open question
  about rights to the prices, below, covers them too.
- **Age rating: 13+** (Ethan, December 31, 2026). See [the answers](#age-rating-answers).
- **Released by hand.** After approval the app waits until Ethan picks the moment.
- **Free to download, with a subscription inside:** $4.99 a month for up to 3 trips.
  The first 14 days are free, with one trip and payment details up front. Payments have
  been live since December 30, 2026, but only allowed accounts can sign in.

## Decide first

These can stop a release, so settle them before the rest.

- [ ] **Rights to show the prices.** Apple's
  [guideline 5.2.2](https://developer.apple.com/app-store/review/guidelines/)
  requires that a third-party service's terms specifically permit the app to use
  and display its content, and Apple can ask for proof. SearchApi's published
  terms do not give that permission (see the table below). Ask SearchApi in writing
  whether a paid app may show its results to the public, and keep the answer. On hold
  since December 30, 2026 (Ethan). Payments went live without waiting for it.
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

- [x] **Sign in with Apple.** Live on the website and in 0.9.0 on TestFlight, with
  token revocation on account deletion. Trying it on a real iPhone is in the list
  below.
  [Guideline 4.8](https://developer.apple.com/app-store/review/guidelines/)
  requires a second login service that collects only name and email, lets people
  hide their email and does not track them for ads. Sign in with Apple meets it.
- [ ] **Subscriptions tried for real.** Payment through Apple and through Stripe is
  built and on. Left: a test purchase on an iPhone. The website's
  first real payment will be a customer's, because Stripe doesn't allow testing with a
  real card. The first subscription has to be sent to App Review together with
  a new app version.
- [ ] **Terms link in the listing.** Apple expects an app with a renewing subscription
  to link its terms of use and privacy policy in the listing as well as in the app.
  The description below has both links. Decide whether VPT's terms also go in as the
  custom license agreement in App Store Connect.
- [x] **Permission before AI chat.** [Guideline
  5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/) requires
  explicit permission before personal data goes to third-party AI, and naming who
  receives it. The Chat tab, and the chat on the website, ask before the first
  message: they name Groq and Langfuse, list what is sent, and offer Allow and Don't
  allow. Without a yes the server refuses chat and the summary above the trips is the
  plain one, so nothing is sent. Settings changes the answer.
- [ ] **Reviewer access: built, and switched off.** Guideline 2.1(a) asks for a working
  demo account when an app has a login. The app has its own sign-in for App Review, with
  a username and password, that shows only while the server has it on. It opens two
  accounts, because a free one never sees the subscribe screen: `reviewer` has example
  trips, and `reviewer-subscribe` has to subscribe first. Left: a build with this
  sign-in in it, and [switching it on](#switch-the-reviewers-sign-in-on).
- [x] **A `production` channel.** The Mobile Deploy workflow makes the App Store build
  and its updates with target `production`, by hand and after an approval. Merges
  reach only the TestFlight app. See [production releases and
  updates](mobile-cicd.md#6-production-releases-and-updates).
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
  Connect from [the answers below](#app-privacy-answers). Keep it the same as the
  privacy policy.
- [x] The privacy policy says what Expo's update check sends, the error text after a
  crash at startup included (PR 555).
- [ ] Check the privacy manifest in the built app. The repo sets none of its own
  (`ios.privacyManifests`), so it holds only what Expo and its libraries declare.
- [ ] Answer the [age rating](https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating/)
  questions from [the answers below](#age-rating-answers).
- [ ] Check the [trader status](https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/)
  answer. Apple wants one even from apps not offered in the EU. Check it again before
  selling there.

## Check on a real iPhone

Use the release candidate from TestFlight.

- [ ] Sign in with Google and with Apple, sign out and sign back in. Delete an account
  from Settings and confirm it is gone.
- [ ] Buy the subscription with an Apple test account, restore it, and cancel it. Then
  delete an account whose Apple subscription is still running.
- [ ] Create a one-way, a round trip and a multi-city trip, and pick flights on each.
  Mark one as bought, and delete the trips.
- [ ] Allow and refuse notifications. With them allowed, tap a price alert from a
  cold start and confirm it opens the right trip.
- [ ] Open Privacy, Terms and Support from the app.
- [ ] Try it in airplane mode, and with the assistant turned off. With the server down it
  was checked on simulators on December 30, 2026.
- [ ] VoiceOver. Large text and dark mode were checked on iPhone and iPad simulators on
  December 30, 2026.
- [ ] iPad, in both orientations, on a real one. Its layout was checked on a simulator on
  December 30, 2026. The app supports iPad, so Apple reviews it there.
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
- [ ] Set the version to 1.0.0 in `apps/mobile/app.config.ts` in its own PR, after the
  [checks for a hand-set version](mobile-cicd.md#5-versioning--branch-ruleset-bypass-for-the-version-bump-push).
  Merging it queues a TestFlight release, which tags `mobile-v1.0.0` once approved. If
  that run is rejected or cancelled first, start it by hand: target `preview`, mode
  `build`, platform `all`, `bump: none`. Any other `bump` skips past 1.0.0.
  A JavaScript fix after that keeps 1.0.0. A native fix gets the next version, and that
  one goes to the App Store.
- [ ] Make the App Store build: Mobile Deploy with target `production`, mode `build`,
  platform `ios`. Submit the build number that run made. The TestFlight build of the
  same version is also in the list, and it would take every merge.
- [ ] Submit for review separately, after everything above.

## Store listing draft

Written on December 30, 2026, updated December 31, from the app as it is in 0.10.0.

| Field | Value |
| --- | --- |
| Name | Vacation Price Tracker |
| Subtitle (30 characters at most) | Flight and hotel price alerts |
| Category | Travel |
| Price | Free, with a subscription inside |
| Availability | United States only. Not on Macs or Apple Vision Pro |
| Keywords (100 at most) | airfare,fare,cheap,trip,planner,travel,deal,drop,airline,ticket,plane,round,multi,city,cost,watch |
| Support URL | https://vacation-price-tracker.ethanasm.me/support |
| Privacy policy | https://vacation-price-tracker.ethanasm.me/privacy |
| Marketing URL | https://vacation-price-tracker.ethanasm.me/ |
| Copyright | Year, then the legal name of the rights holder |

The keywords leave out "booking", because VPT books nothing.

### Promotional text

170 characters at most. It can change without a new version.

> Pick your flights and hotel, and see one total that is checked every day. Get an alert when your trip drops below your price.

### Description

Know when your trip gets cheaper. Track the flights and the hotel for a trip
together, and see one total that is checked every day.

FOLLOW THE FLIGHTS YOU WANT
Track a one-way, round-trip or multi-city trip. Pick exact flights and a hotel, or
follow the cheapest ones. Choose the cabin, the stops and the airlines, and whether
basic fares count.

KNOW A GOOD PRICE WHEN YOU SEE IT
Once a trip has some price history, the app compares today's price with it and says in
plain words whether to buy now or wait. A chart shows how the price has moved.

GET AN ALERT
Set a price, or ask to hear about any drop. Alerts come by email or as a notification
on your phone.

BOOK WHERE YOU LIKE
See who sells what you picked and open the seller's own site. Already bought the
flights? Mark them as bought and keep watching the hotel.

ASK THE ASSISTANT
Ask the AI assistant to set up a one-way or round trip, or to explain a price. It can
make mistakes, so check what it tells you.

SUBSCRIPTION
Using the app needs a subscription. Try it free for 14 days with one trip. After that
it is $4.99 a month for up to 3 trips. You confirm how you will pay when the trial
starts. Apple charges your Apple account when the trial ends, then every month until
you cancel. Cancel in your Apple account settings at least 24 hours before the trial or
the month ends. New subscribers get one free trial.

Vacation Price Tracker does not sell tickets or rooms. Prices come from outside
sources and can change before you book, so confirm them with the airline, hotel or
seller.

Terms of use: https://vacation-price-tracker.ethanasm.me/terms
Privacy policy: https://vacation-price-tracker.ethanasm.me/privacy

### Screenshots

Six for each device, in this order, for iPhone (1206 x 2622) and 13-inch iPad
(2064 x 2752). All six are final, taken on simulators on December 30, 2026. Not
uploaded to App Store Connect yet.

| # | Screen | Headline | Line under it |
| --- | --- | --- | --- |
| 1 | A trip at its lowest price | Know when to book | Flights and hotel in one total, checked every day. |
| 2 | Trip list | Your trips at a glance | A plain verdict on each: buy now, good price or wait. |
| 3 | Picking a flight | Track exact flights | Pick the ones you want and follow their price. |
| 4 | Price history | Watch the price move | Every daily check, on one chart. |
| 5 | Setting an alert | Set your price | Get an alert when your trip drops below it. |
| 6 | Assistant | Ask about your trips | The AI assistant reads your prices and answers. |

- Made-up trips and prices, and each picture says so. Three trips, because that is what
  a subscription covers. No real account details.
- Airline codes instead of logos, because the logos belong to the airlines.
- Taken from a release build on iPhone and iPad simulators, never the app's browser build,
  which hides some faults. Lisbon & Porto is a multi-city trip. The assistant's replies
  are real ones, and every price in them matches the trip page.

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

If a reviewer deletes an account or an example trip, the next sign-in makes it again. An
example trip that leaves within three weeks is replaced then too.

The two accounts take two of the `MAX_USERS` places. They get in even when no place is
left, so that a full app never turns App Review away.

### Notes for App Review

Paste this in once every part in square brackets is filled in, and check it against the
build first. App Store Connect allows 4,000 characters. Its one username and password
field gets `reviewer` and the password. The second account has the same password.

> Vacation Price Tracker follows flight and hotel prices for trips the user sets up and
> sends an alert when a price drops. It does not sell or book travel.
>
> SIGN IN
> Tap "App Review sign-in" on the sign-in screen and use the username and password given
> above. No code is sent. The button is there only for review: the app normally signs
> people in with Google or Apple.
> - "reviewer" has two example trips and doesn't have to subscribe.
> - "reviewer-subscribe", with the same password, sees the subscribe screen.
> To change accounts, sign out in Settings.
>
> WHERE TO LOOK
> 1. The Trips tab lists the trips. Open "Example: New York weekend".
> 2. The trip page shows the total, whether it is a good price, the alert, the price
> history, and the flights and hotels to pick from.
> 3. "Change" beside the alert sets the price that triggers it. A trip with no alert says
> "Set an alert".
> 4. "Book flights" and "Book hotel" list sellers. A seller with a link opens its own
> website in the browser. We take no travel payments.
>
> Prices are checked once a day, at 5 AM Pacific, so they may not change during the
> review. "Refresh" on a trip checks again, about every 30 minutes at most. The earlier
> prices in the two example trips are sample data, so that there is a history to see.
> New ones are real.
>
> SUBSCRIPTION
> One auto-renewing subscription is the only thing sold in the app: $4.99 a month for up
> to 3 trips, after a 14-day free trial with 1 trip. An account without one sees the
> subscribe screen right after signing in. "Restore purchase" is on that screen.
> To test it, sign in as "reviewer-subscribe" and buy on the subscribe screen. The app
> opens after the purchase. If the subscription from an earlier test has ended, the
> screen offers it again.
> A subscription bought on our website also works in the app.
>
> AI ASSISTANT
> The assistant is in the Chat tab and opens from a trip page. It answers questions about
> the user's trips, searches flights and hotels, and can create a one-way or round trip or
> change a trip. Multi-city trips are created with the New trip form. The summary at the top of the Trips tab is also written by AI. Both run on Groq, an outside
> AI company.
> Before the first message, the Chat tab names Groq and Langfuse (which keeps a copy so we
> can fix wrong answers), lists what is sent, and offers "Allow" and "Don't allow". Until
> the user allows it nothing is sent, and the summary is written without AI. Everything
> else works either way. Settings > AI assistant changes the answer.
>
> NOTIFICATIONS
> The app asks for permission only when Push notifications is turned on in Settings.
>
> DELETING AN ACCOUNT
> Settings (top right of the Trips tab), then Delete account, and type DELETE to confirm.
> From the subscribe screen, tap "Settings and delete account". If you delete a review
> account, signing in again makes a new one.

## Age rating answers

For App Store Connect, under App Information. Read against [Apple's
definitions](https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/)
on December 30, 2026. Apple added Shared Location and Dating and Relationships in
November 2026 and [requires both](https://developer.apple.com/news/?id=yxkh08us) with
any submission.

| Question | Answer | Why |
| --- | --- | --- |
| Parental Controls | No | None in the app |
| Age Assurance | No | The app does not check ages |
| Unrestricted Web Access | No | Links open in the phone's browser, not in the app |
| User-Generated Content | No | Nobody sees another person's trips or chats |
| Social Media | No | No feed |
| Messaging and Chat | No | Apple means people talking to each other. The assistant is software |
| Shared Location | No | The app never reads the location |
| Advertising | No | No ads |
| Mature Themes, all of them, Dating and Relationships included | None or No | The assistant is told to talk only about travel |
| Medical or Wellness, all of them | None or No | Not in the app |
| Sexuality or Nudity, all of them | None | Not in the app |
| Violence, all of them | None | Not in the app |
| Chance-Based Activities, all of them | None or No | No gambling, contests or loot boxes |
| Made for Kids | No | |
| Override to Higher Age Rating | 13+ | The privacy policy says VPT is not meant for children under 13 |
| Age Suitability URL | Leave empty | Optional |

These answers alone should give 4+. Ethan chose the override to 13+ on December
31, 2026, so the store page and the privacy policy agree. It becomes a must if the terms
ever set a minimum age.
Apple asked developers to count what an AI assistant might say when they answer, so check
again if the assistant is allowed to talk about more than travel.

## App Privacy answers

For App Store Connect, under App Privacy. "Do you or your third-party partners collect
data from this app?" is **Yes**. **Every type below except Crash Data is linked to the user,
and none is used for tracking.** Checked against the code and the privacy policy on December 30, 2026.

| Data type | Purposes to tick | What it is |
| --- | --- | --- |
| Contact Info: Email Address | App Functionality | Sign-in and email alerts |
| Location: Coarse Location | App Functionality, Analytics | Only the country, which RevenueCat works out from the IP address on the subscribe screen. [RevenueCat's guide marks it as required](https://www.revenuecat.com/docs/platform-resources/apple-platform-resources/apple-app-privacy). The app never asks for the phone's location |
| User Content: Other User Content | App Functionality | Trips, price alerts, and chats with the assistant |
| Search History: Search History | App Functionality | Flight and hotel searches, kept with the trips, the chats and the AI records |
| Identifiers: User ID | App Functionality, Analytics | The account's ID, and Google's or Apple's ID for it. Also in the logs, at RevenueCat and in the AI records |
| Identifiers: Device ID | App Functionality, Analytics | The push token, the IDs Expo makes for the app on that phone, and the one Apple gives each developer's apps on a phone, which RevenueCat's code sends by default from the subscribe screen. [Expo asks for both purposes](https://docs.expo.dev/eas-update/store-privacy-declarations/) |
| Purchases: Purchase History | App Functionality, Analytics | The subscription, and the flights and hotels marked as bought. [RevenueCat requires both purposes](https://www.revenuecat.com/docs/platform-resources/apple-platform-resources/apple-app-privacy) |
| Usage Data: Product Interaction | App Functionality, Analytics | The days the app was opened, to count active users. Logs that say which part of the service an account used and each sign-in (with Google or Apple), kept 30 days, also used to count sign-ins |
| Diagnostics: Crash Data | App Functionality | **Not linked.** After a crash at startup, Expo's update check sends the error text once, and which updates failed. [Expo says to declare it](https://docs.expo.dev/eas-update/store-privacy-declarations/) |
| Diagnostics: Other Diagnostic Data | App Functionality | Error reports with the account's ID |

Leave everything else unticked. The ones that could look wrong:

- **Name:** Google sends it at sign-in. VPT does not store it.
- **Payment Info:** Apple takes the payment, and VPT never sees the card.
- **Precise Location, Contacts, Photos, Audio, Health:** the app does not ask for them.
- **Browsing History:** VPT does not see what happens on a seller's site.
- **Performance Data:** the app does not measure launch time, hangs or battery use.
- **Customer Support:** support is by email, outside the app.
- **Advertising Data, and both advertising purposes:** no ads.

Change this table together with the privacy policy whenever the app starts collecting
something or gains an outside service.
