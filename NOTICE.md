# Rights and third-party material

## This repository's own code

Copyright © 2026 Ethan Smith. The [PolyForm Shield License 1.0.0](LICENSE)
covers the project's original source code, workflows, tests, documentation,
screenshots and app icons. In short, it allows any use except providing a
product that competes with Vacation Price Tracker or with another product the
owner makes from this code; the license text decides. The third-party material
and trademarks below keep their own terms.

The license applies to this version and does not relicense older ones. Versions
published with the MIT License keep it. Revisions from before the MIT License was
added keep the terms stated in them, if any.

## Third-party material in this repository

| Material | Where | Terms |
|:--|:--|:--|
| [shadcn/ui](https://github.com/shadcn-ui/ui), components changed for this project | The components in `apps/web/src/components/ui/` that came from it | MIT License, below |
| [react-loader-spinner](https://github.com/mhnpd/react-loader-spinner), the plane drawing | `apps/web/src/components/ui/plane-loader.tsx` | MIT License, below |
| [Overpass](https://github.com/RedHatOfficial/Overpass) fonts, changed by `scripts/patch-overpass-fonts.py` | `apps/web/src/app/fonts/`, `apps/mobile/assets/fonts/` | SIL Open Font License 1.1, in the `OFL.txt` beside the fonts |
| [Manrope](https://github.com/googlefonts/manrope) font, embedded in a design mockup | `docs/design/aurora/Price Tracker - Aurora - Dark.html` | SIL Open Font License 1.1, in `docs/design/aurora/Manrope-OFL.txt` |
| [OurAirports](https://ourairports.com/data/) airport names and codes, shortened | `apps/web/src/data/airports.ts`, `apps/mobile/lib/airports-data.ts` | Public domain. Credited anyway. |
| Scripts added by the design tool that made the mockups | `docs/design/aurora/image-slot.js`, `docs/design/aurora/support.js`, and copies inside `Price Tracker - Aurora - Dark.html` | Not covered by this project's license |
| Saved [SearchApi](https://www.searchapi.io) answers, shortened, for tests | `apps/api/tests/fixtures/searchapi/` | Not covered by this project's license |

Packages installed from npm and PyPI are not in this repository and keep their
own licenses.

## Trademarks

The Google logo on the sign-in button (`apps/web/public/google-g.svg`,
`apps/mobile/lib/brand/google-g.ts`) is a trademark of Google LLC, used as its
[sign-in branding guidelines](https://developers.google.com/identity/branding-guidelines)
ask. The Apple logo (`apps/web/src/components/provider-button.tsx`,
`apps/mobile/lib/brand/apple-logo.ts`) is a trademark of Apple Inc., used for
Sign in with Apple. Airline, hotel and seller names and logos belong to their owners and are
used only to say whose flight, room or fare is shown. This project is not
affiliated with or endorsed by any of them.

## MIT License for shadcn/ui and react-loader-spinner

> MIT License
>
> Copyright (c) 2023 shadcn (shadcn/ui)
>
> Copyright (c) 2018 Mohan Pd. (react-loader-spinner)
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.
