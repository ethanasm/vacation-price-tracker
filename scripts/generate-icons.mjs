// Run from the repository root with node scripts/generate-icons.mjs.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

// Use the same Sharp installation as the README screenshot tool.
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const sharp = require("sharp");
const mark = readFileSync("docs/design/wayfinding/brand/plane.svg", "utf8");
const teal = "#142529";
const mobile = "apps/mobile/assets";
const web = "apps/web/src/app";

function render(size, artwork = mark) {
  return sharp(Buffer.from(artwork), { density: 720 }).resize(size, size);
}

// Platform launchers apply their own corner masks. Apple requires opaque RGB.
await render(1024).flatten({ background: teal }).toFile(`${mobile}/icon.png`);
await render(1024).flatten({ background: "#0B161A" }).toFile(`${mobile}/icon-dark.png`);
await render(180).flatten({ background: teal }).toFile(`${web}/apple-icon.png`);
await render(1024).toFile(`${mobile}/splash.png`);

// Android shows the central 72 dp of a 108 dp adaptive layer.
function layer(artwork) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-59 -59 354 354">
    <svg width="236" height="236">${artwork}</svg>
  </svg>`;
}
const white = mark.replaceAll(/fill="#[0-9A-F]{6}"/gi, 'fill="#FFFFFF"');
await render(1024, layer(mark)).toFile(`${mobile}/adaptive-icon.png`);
await render(1024, layer(white)).toFile(`${mobile}/adaptive-icon-monochrome.png`);
// Android status bar icons are alpha masks. An opaque launcher would be a solid square.
await render(96, white).toFile(`${mobile}/notification-icon.png`);

// Only the browser and in-app tiles need baked-in corners.
const tile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 236 236">
  <rect width="236" height="236" rx="48" fill="${teal}"/>${mark}
</svg>`;
await render(512, tile).toFile(`${web}/icon.png`);
await render(132, tile).toFile(`${mobile}/brand.png`);
