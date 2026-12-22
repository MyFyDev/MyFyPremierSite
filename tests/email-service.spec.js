import { test, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/*
 * The built site (scripts/build.js), served from its own folder the way a
 * static host serves it, with the contact form pointed at the email service.
 * The service is stubbed in the browser: a test run must never send an email.
 */
const PORT = 8097;
const ROOT = path.resolve(import.meta.dirname, '..');
const SERVICE = 'https://email.example.test/v1/messages';
const TOKEN = 'pf_test_0123456789abcdef';
const BASE = `http://localhost:${PORT}`;

test.describe('the built site', () => {
  test.describe.configure({ mode: 'serial' });
  let site, out;

  test.beforeAll(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'one run is enough: the form itself is covered in contact-form.spec.js');
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'premier-dist-'));
    execFileSync('node', ['scripts/build.js', '--require-email-service', '--out', out], {
      cwd: ROOT, env: { ...process.env, EMAIL_SERVICE_URL: SERVICE, CONTACT_FORM_TOKEN: TOKEN }
    });
    site = spawn('node', ['server.js'], {
      cwd: ROOT, stdio: 'ignore',
      env: { ...process.env, HOST: 'localhost', HTTP_PORT: String(PORT), LOG_LEVEL: 'warn', WEB_ROOT: out, SSL_KEY: '', SSL_CERT: '' }
    });
    await expect.poll(() => fetch(BASE).then(r => r.status, () => 0), { timeout: 15000 }).toBe(200);
  });

  test.afterAll(() => {
    if (site) site.kill();
    if (out) fs.rmSync(out, { recursive: true, force: true });
  });

  test('holds the pages, the assets and a static host\'s files, and nothing else from the repository', async () => {
    const top = fs.readdirSync(out).sort();
    expect(top).toEqual(['404.html', '_headers', 'assets', 'contact-us.html', 'index.html', 'privacy-policy.html', 'robots.txt', 'rv-financing.html', 'sitemap.xml', 'terms-and-conditions.html', 'thank-you.html', 'yacht-financing.html']);
    expect(fs.readFileSync(path.join(out, '_headers'), 'utf8')).toContain('X-Content-Type-Options: nosniff');
    for (const file of ['/server.js', '/.env', '/package.json', '/contact.js']) {
      expect((await fetch(BASE + file)).status).toBe(404);
    }
    expect((await fetch(`${BASE}/assets/css/site.css`)).status).toBe(200);
  });

  test('the contact form sends its token and short field names to the email service as JSON', async ({ page }) => {
    let sent = null;
    await page.route(SERVICE, route => {
      sent = { headers: route.request().headers(), body: route.request().postDataJSON() };
      return route.fulfill({ json: { success: true }, headers: { 'access-control-allow-origin': BASE } });
    });
    await page.goto(`${BASE}/contact-us.html`);
    await expect(page.locator('.contact-form')).toHaveAttribute('action', SERVICE);
    await page.getByLabel('First Name').fill('Test');
    await page.getByLabel('Last Name').fill('Visitor');
    await page.locator('#f-phone').fill('5024984212');
    await page.getByLabel('Email').fill('test@example.com');
    await page.getByLabel('Message').fill('Hello');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();

    await expect(page.locator('.form-status')).toContainText('Thank you');
    expect(sent.headers['content-type']).toContain('application/json');
    expect(sent.body).toEqual({
      token: TOKEN,
      fields: { _hp: '', fn: 'Test', ln: 'Visitor', cc: '+1', ph: '(502) 498-4212', em: 'test@example.com', msg: 'Hello' }
    });
    // nothing in the request says who receives it
    expect(JSON.stringify(sent.body)).not.toMatch(/@(?!example\.com)/);
  });

  test('a refusal from the service is shown as a failure and the form keeps what was typed', async ({ page }) => {
    await page.route(SERVICE, route => route.fulfill({ status: 502, json: { success: false, message: 'no' }, headers: { 'access-control-allow-origin': BASE } }));
    await page.goto(`${BASE}/contact-us.html`);
    await page.getByLabel('First Name').fill('Test');
    await page.getByLabel('Last Name').fill('Visitor');
    await page.locator('#f-phone').fill('5024984212');
    await page.getByLabel('Email').fill('test@example.com');
    await page.getByLabel('Message').fill('Hello');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();
    await expect(page.locator('.form-status')).toHaveClass(/is-error/);
    await expect(page.getByLabel('First Name')).toHaveValue('Test');
  });

  test('with a Worker name, the build adds an assets-only Worker config and keeps it from being served', async () => {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'premier-dist-'));
    execFileSync('node', ['scripts/build.js', '--out', elsewhere], {
      cwd: ROOT, stdio: 'pipe',
      env: { ...process.env, EMAIL_SERVICE_URL: SERVICE, CONTACT_FORM_TOKEN: TOKEN, CLOUDFLARE_WORKER_NAME: 'myfypremiersite-staging' }
    });
    const config = JSON.parse(fs.readFileSync(path.join(elsewhere, 'wrangler.jsonc'), 'utf8'));
    expect(config).toEqual({
      name: 'myfypremiersite-staging',
      compatibility_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      assets: { directory: '.', not_found_handling: '404-page' }
    });
    // no script: an assets-only Worker
    expect(config.main).toBeUndefined();
    expect(fs.readFileSync(path.join(elsewhere, '.assetsignore'), 'utf8').split('\n')).toEqual(expect.arrayContaining(['wrangler.jsonc', '.assetsignore']));
    // nothing Cloudflare would install or build from
    expect(fs.existsSync(path.join(elsewhere, 'package.json'))).toBe(false);
    // without the name, the build is as before (the first test lists it)
    expect(fs.existsSync(path.join(out, 'wrangler.jsonc'))).toBe(false);
    expect(() => execFileSync('node', ['scripts/build.js', '--out', elsewhere], { cwd: ROOT, stdio: 'pipe', env: { ...process.env, CLOUDFLARE_WORKER_NAME: 'Not A Name' } })).toThrow(/CLOUDFLARE_WORKER_NAME/);
    fs.rmSync(elsewhere, { recursive: true, force: true });
  });

  test('a build for a static host fails without the email service settings', async () => {
    const env = { ...process.env };
    delete env.EMAIL_SERVICE_URL;
    delete env.CONTACT_FORM_TOKEN;
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'premier-dist-'));
    expect(() => execFileSync('node', ['scripts/build.js', '--require-email-service', '--out', elsewhere], { cwd: ROOT, env, stdio: 'pipe' })).toThrow(/EMAIL_SERVICE_URL/);
    fs.rmSync(elsewhere, { recursive: true, force: true });
  });
});
