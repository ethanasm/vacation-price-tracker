# Wayfinding design reference

**This replaces [`docs/design/aurora/`](../aurora/) as the design reference** for
Vacation Price Tracker on web, mobile and email.

Wayfinding is airport signage: a sign-yellow (`#FFCE00`) band carrying the page
title and route, ink (`#1B1D21`) text and 2px ink borders on controls, flat
panels with no shadows, go green (`#00794F`) and hold orange (`#C2410C`)
verdicts, stop red (`#B3261E`) for destructive actions, and the Overpass type
family.

These files are a mockup build, not production code. Read them as a spec and
rebuild in the app's own stack.

| File | What it is |
|:--|:--|
| `index.html` | Review page: pick a screen and state, switch light and dark, preview at each width class; a notes tab lists tokens and rules |
| `app.html`, `app.js` | The screens the review page frames |
| `wf.css` | Reference stylesheet: tokens first, then components, then layouts by width class |
| `routes.js`, `routes.json` | The screen and state list |
| `brand/plane.svg` | Plane pictogram the app icons, favicon and splash are generated from |

Open `index.html` in a browser (it loads Overpass from Google Fonts).

## App icon

The production mark follows the preferred [Wayfinding Modernist pairing](https://github.com/ethanasm/brain/blob/main/projects/vacation-price-tracker/ui-design/assets/vpt-ui-s1-icon-pairing-v2.jpg).
Edit `brand/plane.svg`, then run `node scripts/generate-icons.mjs` from the
repository root with dependencies installed. Commit the generated PNGs together.
The mobile launcher and Apple touch icons use system masks. Android adaptive
layers include extra transparent space for cropping. Only the browser and
in-app tiles have rounded corners built in. Keep the splash and adaptive
backgrounds in `apps/mobile/app.config.ts` aligned with the default teal.
