// Decode base64-stored binary assets into public/ before build.
// The logo animation WebP is kept as base64 text in src/assets so it can
// travel through text-only Git pushes; the built site serves the real .webp.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = [
  ['src/assets/wapix-logo-anim.b64.txt', 'public/wapix-logo-anim.webp'],
  ['src/assets/wapix-logo-poster.b64.txt', 'public/wapix-logo-poster.webp'],
];
for (const [src, dest] of assets) {
  const b64 = readFileSync(join(root, src), 'utf8').replace(/\s/g, '');
  mkdirSync(dirname(join(root, dest)), { recursive: true });
  writeFileSync(join(root, dest), Buffer.from(b64, 'base64'));
  console.log('decoded', dest);
}
