import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Emit a self-contained server (.next/standalone/apps/web/server.js) so the
  // prod Docker image can run it without a full node_modules install. Tracing
  // starts at the workspace root because pnpm keeps dependencies in the
  // root node_modules/.pnpm store.
  output: "standalone",
  outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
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
