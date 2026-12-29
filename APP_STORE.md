# Vacation Price Tracker for iPhone and iPad

What has to be true before the app goes to App Review, and a draft of the store
listing. The app is on TestFlight today, for internal testers. Rules quoted here
were read on December 28, 2026; check them again before submitting.

## Decide first

These can stop a release, so settle them before the rest.

- [ ] **Rights to show the prices.** Apple's
  [guideline 5.2.2](https://developer.apple.com/app-store/review/guidelines/)
  requires that a third-party service's terms specifically permit the app to use
  and display its content, and Apple can ask for proof.

  | Source | Used for | Permission today |
  | --- | --- | --- |
  | SearchApi | All flights and hotels, once `flight_provider` is `searchapi` | None found. It is a paid API that returns Google Flights and Google Hotels results, and paying for it does not settle Google's rights. |
  | Google Flights (`fast-flights`) | Round trips first, and any flight search when it is the chosen provider | None. Google offers no public flight search API. |
  | Skiplagged | All hotels, and flights | None. Its [terms](https://skiplagged.com/terms) ban public display and commercial use, and automated access without written permission. They do not mention its [MCP server](https://skiplagged.github.io/mcp), which is free and needs no key. |
  | Kiwi.com | Flights | None. Its [terms](https://www.kiwi.com/en/pages/content/terms/) grant no license and ban commercial use. They do not mention its MCP server. |
  | ITA Matrix | Multi-city tickets | None. Left out of the App Store version (next section). |

  The rows below SearchApi are the earlier sources, which are being removed. Both
  sets of terms were read on December 29, 2026. Ask SearchApi in writing
  whether an app may show its results to the public, and keep the answer.
- [ ] **Airline logos and hotel photos.** Logos load from Kiwi.com's image server
  and photos from the hotel search results. Guideline 5.2.1 bars protected
  material used without permission. Confirm the rights, or show plain airline
  codes and the hotel placeholder.
- [ ] **Who can sign up.** Sign-in is limited to an allowlist
  (`AUTH_ALLOWED_EMAILS`), so a member of the public who installs the app is
  turned away. Decide on open sign-up, the account cap (`MAX_USERS`) and whether
  new accounts wait for approval (`SIGNUP_REQUIRES_APPROVAL`).

## Build before submitting

- [ ] **Leave multi-city out of the App Store version.** Decided December 28,
  2026: ITA Matrix is for personal use only. The `multi_city_trips` flag is
  global, and turning it off also stops per-ticket pricing for one-way and
  round trips, so this needs its own per-user or per-build switch. It has to
  cover the trip form, the assistant, existing multi-city trips and the server's
  Matrix calls.
- [ ] **Sign in with Apple.** Google is the only way in.
  [Guideline 4.8](https://developer.apple.com/app-store/review/guidelines/)
  requires a second login service that collects only name and email, lets people
  hide their email and does not track them for ads. Sign in with Apple meets it.
  Account deletion must then also revoke the Apple token. The website needs the
  same button, so someone who signs up on iPhone can sign in there.
- [ ] **Permission before AI chat.**
  [Guideline 5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/)
  requires explicit permission before personal data goes to third-party AI, and
  naming who receives it. The assistant sends Groq the message, the recent
  conversation, the account's email address and creation date, the trips with what
  was bought, and search results. Langfuse records all of that. The home page
  summary also goes to Groq. The privacy policy has the full list. Ask before the first use of either, and keep
  both working or hidden when the answer is no. Consider not sending the email
  address at all.
- [ ] **Reviewer access.** Guideline 2.1(a) asks for a working demo account when
  an app has a login. Google sign-in can ask a reviewer for a code sent to
  someone else's phone, and the allowlist would refuse them anyway. Build a way in
  that works from anywhere, with trips and price history already there. It must not
  use the test sign-in routes, which stay off in production.
- [ ] **Ship from the `production` channel.** `mobile-deploy.yml` builds with the
  `preview-store` profile, whose channel is `preview`, and publishes an update to
  that channel after each JavaScript-only merge. An App Store build made that way
  would take every merge without a release. Use the `production` profile, which
  has its own channel, and add a deliberate step for publishing to it.
- [ ] **A support page.** App Store Connect requires a Support URL, and guideline
  1.5 wants an easy way to reach you there. The site has none. Add `/support` with
  the contact address and answers to common questions, and link it from Settings.
- [ ] **Legal links before sign-in.** On mobile they are only in Settings, which
  needs an account. Add Privacy and Terms to the sign-in screen, as the website has.

- [ ] **Price alerts on.** The listing promises them, and the `push_notifications`
  and `email_notifications` flags start off. Confirm both are on in production and
  that a real price drop reaches a real iPhone.

## Privacy and legal

- [x] Legal contact email and governing law are set in production. The live
  [privacy](https://vacation-price-tracker.ethanasm.me/privacy) and
  [terms](https://vacation-price-tracker.ethanasm.me/terms) pages show real values
  (checked December 29, 2026).
- [ ] The contact is a personal address. Tiny Transit uses one on the app's
  domain; consider the same here, and check that mail to it arrives.
- [x] The privacy policy and terms name the price sources, SearchApi included.
- [ ] Read the privacy, terms and account deletion pages in full, against what the
  release build does. Decide whether to keep the promise of 30-day answers to
  deletion emails.
- [ ] Complete [App Privacy](https://developer.apple.com/app-store/app-privacy-details/)
  in App Store Connect. Expect to declare email address, user ID, device ID (the
  push token), chat messages, trips and searches, and error logs, all linked to
  the account and none used for tracking. Keep it the same as the privacy policy.
- [ ] Check the privacy manifest in the built app. The repo sets none of its own
  (`ios.privacyManifests`), so it holds only what Expo and its libraries declare.
- [ ] Answer the [age rating](https://developer.apple.com/help/app-store-connect/manage-app-information/set-an-app-age-rating/)
  questions, including those about AI chat. The privacy policy says the service is
  not for children under 13.
- [ ] Declare [trader status](https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/)
  or leave the EU out. Without it the app is not listed there.

## Check on a real iPhone

Use the release candidate from TestFlight.

- [ ] Sign in, sign out and sign back in. Delete an account from Settings and
  confirm it is gone.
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
- [ ] The server is up for the whole review. It runs on a home machine that
  sometimes drops its connection, and an outage during review is a rejection.

## App Store Connect

- [ ] Reserve the store name. The app shows as "Price Tracker" on the Home Screen;
  Apple wants the two names to be similar.
- [ ] Build with the iOS 27 SDK. It is
  [reported as required](https://www.macobserver.com/news/april-2027-sdk-requirement-five-platforms/)
  for uploads from April 2027. Confirm on Apple's
  [requirements page](https://developer.apple.com/news/upcoming-requirements/).
- [ ] Screenshots at the [required sizes](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/):
  one iPhone set (1206 x 2622) and one 13-inch iPad set (2064 x 2752). Apps built
  with the iOS 27.1 SDK or later also need iPhone Duo shots from April 2027.
- [ ] Bundle ID `me.ethanasm.vacation-price-tracker`, signing, icon, price (free),
  countries and agreements.
- [ ] Encryption declaration. The app declares no non-exempt encryption
  (`usesNonExemptEncryption: false`). Recheck it if dependencies change.
- [ ] App Review contact name, email and phone number.
- [ ] Set the version to 1.0.0 in `apps/mobile/app.config.ts` in its own PR, after
  the `production` channel work above, because merging it starts a release build.
  The workflow keeps a hand-set version for that build only, so use `bump: none`
  for any later 1.0.0 build. See [mobile CI/CD](docs/mobile-cicd.md).
- [ ] Submit for review separately, after everything above.

## Store listing draft

| Field | Value |
| --- | --- |
| Name | Vacation Price Tracker |
| Subtitle | Flight and hotel price alerts |
| Category | Travel |
| Keywords | airfare,fare,cheap,trip,planner,travel,deal,drop,airline,booking,round trip |
| Support URL | https://vacation-price-tracker.ethanasm.me/support (not built) |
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

Vacation Price Tracker does not sell tickets or rooms. Prices come from outside
sources and can change before you book, so confirm them with the airline, hotel or
seller.

### Screenshots

Lead with a trip that is at its lowest price. Then the trip list, picking a flight,
the price history, a price alert and the assistant. Use made-up trips and no real
account details. Leave out multi-city.

### Notes for App Review

Draft once reviewer access is built. Cover how to sign in, which trip to open
first, that prices update daily, that nothing can be bought in the app, where
account deletion is (Settings), and how the assistant asks for permission.
