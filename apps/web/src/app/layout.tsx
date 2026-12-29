import type { Metadata } from "next";
import localFont from "next/font/local";
import { AuthProvider } from "../context/AuthContext";
import { FeaturesProvider } from "../context/FeaturesContext";
import { ThemeProvider } from "../context/ThemeContext";
import { SSEProvider } from "../lib/sse-provider";
import { Toaster } from "../components/ui/sonner";
import "./globals.css";
import styles from "./layout.module.css";

// Overpass, self-hosted: the upstream font gives the " · " separator no
// width, so these files are patched (scripts/patch-overpass-fonts.py).
const body = localFont({
  src: [
    { path: "./fonts/overpass-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/overpass-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/overpass-700.woff2", weight: "700", style: "normal" },
    { path: "./fonts/overpass-800.woff2", weight: "800", style: "normal" },
    { path: "./fonts/overpass-900.woff2", weight: "900", style: "normal" },
  ],
  variable: "--font-body",
});

export const metadata: Metadata = {
  // Link previews need absolute image URLs. Inlined when the image is built.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://localhost:3000"),
  title: "Vacation Price Tracker",
  description: "Track flight and hotel prices for your next trip.",
  // Next fills each page's preview title and description from its own metadata,
  // and the image from opengraph-image.png.
  openGraph: { type: "website", siteName: "Vacation Price Tracker", locale: "en_US" },
  twitter: { card: "summary_large_image" },
};

function SiteFooter() {
  const year = new Date().getFullYear();

  return (
    <footer className={styles.footer}>
      <span>Track flight and hotel prices without the spreadsheet sprawl.</span>
      <span className={styles.divider} aria-hidden="true">
        ·
      </span>
      <span>(c) {year} Ethan Smith</span>
    </footer>
  );
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={body.variable} suppressHydrationWarning>
      <head>
        <script
          // biome-ignore lint/security/noDangerouslySetInnerHtml: static theme-detection snippet to prevent FOUC; no user input is interpolated
          dangerouslySetInnerHTML={{
            __html: `
(function() {
  var STORAGE_KEY = 'theme-mode';
  var mode = localStorage.getItem(STORAGE_KEY) || 'system';
  var dark = false;
  if (mode === 'dark') {
    dark = true;
  } else if (mode === 'system') {
    var hour = new Date().getHours();
    dark = hour >= 18 || hour < 8;
  }
  if (dark) {
    document.documentElement.classList.add('dark');
  }
})();
`,
          }}
        />
      </head>
      <body>
        <ThemeProvider>
          <AuthProvider>
            <FeaturesProvider>
              <SSEProvider showToasts>
                {children}
                <SiteFooter />
                <Toaster position="top-right" richColors closeButton />
              </SSEProvider>
            </FeaturesProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
