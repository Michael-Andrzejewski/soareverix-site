// Adds content hashes to asset URLs in public/index.html, public/tapestry.html, and public/karyon.html.
//
// soareverix.com serves JS and CSS with a 4-hour browser cache but never caches
// HTML, so without this a visitor can get new HTML running yesterday's code.
// Runs on every Cloudflare build through "postinstall", since the build command
// is `npm ci`. Run it by hand with `npm run stamp`.
import { createHash } from 'node:crypto';
import fs from 'node:fs';

function stampFile(page, assets) {
  let html = fs.readFileSync(page, 'utf8');
  for (const [relPath, filePath] of assets) {
    const hash = createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 10);
    const escaped = relPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const url = new RegExp(`${escaped}(\\?v=[0-9a-f]+)?"`, 'g');
    if (!url.test(html)) throw new Error(`${page} does not reference ${relPath}`);
    html = html.replace(url, `${relPath}?v=${hash}"`);
    console.log(`${page}: ${relPath}?v=${hash}`);
  }
  fs.writeFileSync(page, html);
}

stampFile('public/index.html', [
  ['assets/star.css', 'public/assets/star.css'],
  ['assets/star-data.js', 'public/assets/star-data.js'],
  ['assets/star-shards.js', 'public/assets/star-shards.js'],
  ['assets/star-content.js', 'public/assets/star-content.js'],
  ['assets/star-app.js', 'public/assets/star-app.js'],
]);

if (fs.existsSync('public/tapestry.html')) {
  stampFile('public/tapestry.html', [
    ['tapestry-data/index.js', 'public/tapestry-data/index.js'],
  ]);
}

if (fs.existsSync('public/karyon.html')) {
  stampFile('public/karyon.html', [
    ['assets/karyon.css', 'public/assets/karyon.css'],
    ['assets/ascii.js', 'public/assets/ascii.js'],
    ['assets/app.js', 'public/assets/app.js'],
  ]);
}
