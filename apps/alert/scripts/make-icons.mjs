// Builds the Toyam Alert icons (red, so it never looks like the field app's orange badge): a white bell with "SOS".
// Run from apps/alert: node scripts/make-icons.mjs   (uses sharp from the workspace node_modules, like apps/field)
// Writes assets/icon.png, assets/adaptive-foreground.png, assets/adaptive-background.png,
// assets/adaptive-monochrome.png (referenced from app.json).
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sharp = require('sharp');
const OUT = new URL('../assets/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const RED = '#B42318';
const FONT = "'Liberation Sans', 'Arial', 'DejaVu Sans', sans-serif";

/** White bell + SOS, centred in the adaptive-icon safe zone (inner 66 %). */
function mark(color = '#FFFFFF') {
  return `
    <path d="M512 250 C 420 250 362 318 362 410 L 362 520 L 320 590 L 704 590 L 662 520 L 662 410 C 662 318 604 250 512 250 Z"
      fill="${color}"/>
    <rect x="496" y="222" width="32" height="40" rx="12" fill="${color}"/>
    <circle cx="512" cy="622" r="34" fill="${color}"/>
    <text x="512" y="776" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="128"
      letter-spacing="10" fill="${color}">SOS</text>`;
}

const svg = (body, bg = null) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  ${bg ? `<rect width="1024" height="1024" fill="${bg}"/>` : ''}${body}</svg>`;

const files = {
  'icon.png': svg(mark(), RED),
  'adaptive-foreground.png': svg(mark()),
  'adaptive-background.png': svg('', RED),
  'adaptive-monochrome.png': svg(mark()),
};
for (const [name, src] of Object.entries(files)) {
  writeFileSync(OUT + name, await sharp(Buffer.from(src)).png().toBuffer());
  console.log(`wrote assets/${name}`);
}
