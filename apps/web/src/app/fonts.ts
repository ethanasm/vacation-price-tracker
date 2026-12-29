import localFont from "next/font/local";

// Overpass, self-hosted: the upstream font gives the " · " separator no
// width, so these files are patched (scripts/patch-overpass-fonts.py).
export const body = localFont({
  src: [
    { path: "./fonts/overpass-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/overpass-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/overpass-700.woff2", weight: "700", style: "normal" },
    { path: "./fonts/overpass-800.woff2", weight: "800", style: "normal" },
    { path: "./fonts/overpass-900.woff2", weight: "900", style: "normal" },
  ],
  variable: "--font-body",
});
