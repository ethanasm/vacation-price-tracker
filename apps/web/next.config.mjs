import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { securityHeaders } from "./security-headers.mjs";

// The workspace root, when there is one. The dev container mounts only
// apps/web at /app, where "../.." would be "/", so fall back to Next's
// default there.
const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const hasWorkspace = existsSync(`${workspaceRoot}/pnpm-workspace.yaml`);

if (process.argv.includes("build") && !process.env.NEXT_PUBLIC_SITE_URL) {
  console.warn("NEXT_PUBLIC_SITE_URL is not set: link preview images will point at https://localhost:3000.");
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Stop `next dev` from writing its own AGENTS.md here: the instructions for
  // coding agents are in CLAUDE.md. Each option controls one block of that file.
  // agentUpgrade also turns off Next's upgrade and security-advisory notices;
  // `pnpm audit --prod` in `pnpm verify` covers advisories.
  agentRules: false,
  experimental: { agentUpgrade: false },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({
          apiUrl: process.env.NEXT_PUBLIC_API_URL,
          isDev: process.env.NODE_ENV === "development",
        }),
      },
    ];
  },
  // Emit a self-contained server (.next/standalone/apps/web/server.js) so the
  // prod Docker image can run it without a full node_modules install. Tracing
  // starts at the workspace root because pnpm keeps dependencies in the
  // root node_modules/.pnpm store.
  output: "standalone",
  ...(hasWorkspace ? { outputFileTracingRoot: workspaceRoot } : {}),
  // The app's only next/image is an `unoptimized` SVG, so the image
  // optimizer never runs. Turning it off app-wide lets the standalone output
  // drop sharp and its libvips binaries (~38 MB, glibc and musl copies).
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    // Paths are relative to apps/web; pnpm keeps packages in the root store.
    "*": ["../../node_modules/.pnpm/sharp@*/**", "../../node_modules/.pnpm/@img+*/**"],
  },
};

export default nextConfig;
