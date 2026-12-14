#!/usr/bin/env node
/*
 * Builds the site into dist/: exactly the files a visitor may be served, and
 * nothing else from the repository (no server, no .env, no keys). dist/ is
 * what a static host publishes, and what server.js serves when the site is
 * run against the email service.
 *
 *   node scripts/build.js [--require-email-service] [--out <folder>]
 *
 * What goes in: every top-level .html page, assets/, robots.txt, sitemap.xml,
 * plus two files a static host reads: _headers (the headers server.js sets)
 * and 404.html (without one a static host answers every unknown address with
 * the home page).
 *
 * The contact form. With both of these set, the form in contact-us.html is
 * pointed at the email service:
 *
 *   EMAIL_SERVICE_URL     the service's address for messages, for example
 *                         https://mail.myfyservices.com/v1/messages
 *   CONTACT_FORM_TOKEN    this form's public token there (it says which form
 *                         this is; who receives the message is the service's
 *                         configuration, not the page's)
 *
 * With neither, the form keeps posting to this site's own /v1/contact, which
 * only exists when server.js serves the site. A static host has no such
 * endpoint, so its build passes --require-email-service and fails without
 * the two values.
 *
 * Cloudflare. The site is served by an assets-only Worker: no script, just
 * these files. With this set, the build also writes the Worker's own config
 * into dist/:
 *
 *   CLOUDFLARE_WORKER_NAME   the Worker's name in Cloudflare, exactly (a
 *                            deploy under any other name is refused)
 *
 * dist/wrangler.jsonc names dist/ itself as the assets folder, so the Worker's
 * build is pointed at dist/ as its root directory. That matters: Cloudflare
 * installs npm dependencies whenever it finds a package.json in the root
 * directory, whatever the build command says, and this project's cannot be
 * installed there (a private dependency over SSH). In dist/ there is no
 * package.json, so nothing is installed and nothing is built: the deploy
 * command (npx wrangler deploy) uploads the files. dist/.assetsignore keeps
 * the two config files themselves from being served.
 *
 * No dependencies: the build host runs this without installing the project.
 */
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.join(import.meta.dirname, '..');
const FORM_TAG = /<form class="contact-form"[^>]*>/g;
const TOKEN = /^[A-Za-z0-9_-]{16,80}$/;

const HEADERS = `/*
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=3600
`;

const WORKER_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
// Raise this deliberately, not on every build: it pins the Workers runtime
// behaviour the site was last checked against.
const COMPATIBILITY_DATE = '2026-12-14';

// dist/wrangler.jsonc for an assets-only Worker, or null when the build is
// not for Cloudflare. Throws on a name Cloudflare would not accept.
export function workerConfig(env = process.env) {
  const name = String(env.CLOUDFLARE_WORKER_NAME || '').trim();
  if (!name) return null;
  if (!WORKER_NAME.test(name)) throw new Error('CLOUDFLARE_WORKER_NAME is not a Worker name (lower-case letters, digits and dashes)');
  return {
    name,
    compatibility_date: COMPATIBILITY_DATE,
    // no "main": there is no Worker script, only files
    assets: { directory: '.', not_found_handling: '404-page' }
  };
}

const NOT_FOUND = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found | MyFy Premier</title>
<meta name="robots" content="noindex">
<link rel="icon" type="image/svg+xml" href="/assets/img/25a1a4_04eaa099d2434d459ed9840a1c580ee4.svg">
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#183131;color:#fff;font-family:Lato,-apple-system,'Segoe UI',Arial,sans-serif;text-align:center}
main{padding:2rem;max-width:32rem}
img{width:180px;height:auto;margin-bottom:2rem}
h1{font-family:'Playfair Display',Georgia,serif;font-weight:400;font-size:2rem;margin:0 0 1rem}
p{line-height:1.6;margin:0 0 2rem}
a{display:inline-block;padding:.8rem 2rem;background:#e5c69c;color:#000;text-decoration:none;border-radius:2px}
</style>
</head>
<body>
<main>
  <img src="/assets/img/logo-myfy.svg" alt="MyFy Premier">
  <h1>We couldn’t find that page</h1>
  <p>The address may have changed, or the page may no longer exist.</p>
  <a href="/">Back to the home page</a>
</main>
</body>
</html>
`;

// The form's settings from the environment: { url, token }, null when the
// form stays on this site's own endpoint. Throws on a half-set or bad pair.
export function emailService(env = process.env) {
  const url = String(env.EMAIL_SERVICE_URL || '').trim();
  const token = String(env.CONTACT_FORM_TOKEN || '').trim();
  if (!url && !token) return null;
  if (!url || !token) throw new Error('EMAIL_SERVICE_URL and CONTACT_FORM_TOKEN go together: one is set and the other is not');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('EMAIL_SERVICE_URL is not a URL'); }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) throw new Error('EMAIL_SERVICE_URL must be https');
  if (!TOKEN.test(token)) throw new Error('CONTACT_FORM_TOKEN is not a form token');
  return { url: parsed.href, token };
}

// contact-us.html with its form pointed at the email service.
export function pointFormAt(html, service) {
  const tags = html.match(FORM_TAG) || [];
  if (tags.length !== 1) throw new Error(`contact-us.html should hold exactly one <form class="contact-form">, found ${tags.length}`);
  return html.replace(FORM_TAG, `<form class="contact-form" action="${service.url}" method="POST" data-token="${service.token}">`);
}

// -> { out, files, service }
export function build({ root = REPO, out = path.join(REPO, 'dist'), env = process.env, requireEmailService = false } = {}) {
  const service = emailService(env);
  if (requireEmailService && !service) {
    throw new Error('this build needs EMAIL_SERVICE_URL and CONTACT_FORM_TOKEN: without them the contact form would post to an endpoint a static host does not have');
  }

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const pages = fs.readdirSync(root).filter(f => f.endsWith('.html'));
  if (!pages.includes('index.html')) throw new Error(`no index.html in ${root}`);
  for (const page of pages) {
    let html = fs.readFileSync(path.join(root, page), 'utf8');
    if (service && page === 'contact-us.html') html = pointFormAt(html, service);
    fs.writeFileSync(path.join(out, page), html);
  }
  for (const file of ['robots.txt', 'sitemap.xml']) fs.copyFileSync(path.join(root, file), path.join(out, file));
  fs.cpSync(path.join(root, 'assets'), path.join(out, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(out, '_headers'), HEADERS);
  if (!pages.includes('404.html')) fs.writeFileSync(path.join(out, '404.html'), NOT_FOUND);

  const worker = workerConfig(env);
  if (worker) {
    fs.writeFileSync(path.join(out, 'wrangler.jsonc'), `${JSON.stringify(worker, null, 2)}\n`);
    fs.writeFileSync(path.join(out, '.assetsignore'), 'wrangler.jsonc\n.assetsignore\n.wrangler\n');
  }

  const count = dir => fs.readdirSync(dir, { withFileTypes: true })
    .reduce((n, entry) => n + (entry.isDirectory() ? count(path.join(dir, entry.name)) : 1), 0);
  return { out, files: count(out), service, worker };
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  try {
    const result = build({
      requireEmailService: args.includes('--require-email-service'),
      ...(at !== -1 && args[at + 1] ? { out: path.resolve(args[at + 1]) } : {}),
    });
    console.log(`Built ${result.files} files into ${path.relative(process.cwd(), result.out) || '.'}/`);
    console.log(result.service
      ? `Contact form: posts to ${result.service.url}`
      : 'Contact form: posts to this site\'s own /v1/contact (EMAIL_SERVICE_URL is not set)');
    if (result.worker) console.log(`Cloudflare Worker config: ${result.worker.name} (assets only; root directory dist/)`);
  } catch (e) {
    console.error(`Build failed: ${e.message}`);
    process.exit(1);
  }
}
