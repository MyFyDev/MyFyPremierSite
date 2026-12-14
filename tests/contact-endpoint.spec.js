import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

/*
 * POST /v1/contact (contact.js), against a stand-in for SendGrid: a test run
 * must never send a real email. The site runs as its own process on its own
 * port, with SENDGRID_API_URL pointed at the stand-in.
 */
const PORT = 8095;
const STUB_PORT = 8096;
const ROOT = path.resolve(import.meta.dirname, '..');
const URL_ = `http://localhost:${PORT}/v1/contact`;

const good = { 'First Name': 'Test', 'Last Name': 'Visitor', Phone: '(502) 498-4212', email: 'visitor@example.com', Message: 'Hello <b>there</b>' };
const post = (fields, headers = {}) => fetch(URL_, {
  method: 'POST',
  headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...headers },
  body: new URLSearchParams(fields)
});

test.describe('the contact endpoint', () => {
  test.describe.configure({ mode: 'serial' });

  let site, stub;
  const received = [];
  let stubStatus = 202;

  test.beforeAll(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'one run is enough: no browser is involved');
    stub = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        received.push({ authorization: req.headers.authorization, message: JSON.parse(body) });
        res.writeHead(stubStatus, { 'content-type': 'application/json' });
        res.end(stubStatus < 400 ? '' : '{"errors":[{"message":"the sender is not verified"}]}');
      });
    });
    await new Promise(resolve => stub.listen(STUB_PORT, resolve));
    site = spawn('node', ['server.js'], {
      cwd: ROOT,
      env: {
        ...process.env, HOST: 'localhost', HTTP_PORT: String(PORT), LOG_LEVEL: 'none', SSL_KEY: '', SSL_CERT: '',
        SENDGRID_API_URL: `http://localhost:${STUB_PORT}/v3/mail/send`,
        SENDGRID_API_KEY: 'test-key', SENDGRID_EMAIL_ADDRESS: 'sender@example.com',
        CONTACT_TO: 'inbox@example.com', CONTACT_CC: 'copy@example.com'
      },
      stdio: 'ignore'
    });
    await expect.poll(() => fetch(`http://localhost:${PORT}/robots.txt`).then(r => r.status).catch(() => 0), { timeout: 10000 }).toBe(200);
  });

  test.afterAll(async () => {
    site?.kill('SIGKILL');
    if (stub?.listening) await new Promise(resolve => stub.close(resolve));
  });

  test.beforeEach(() => { received.length = 0; stubStatus = 202; });

  test('a valid enquiry is sent through SendGrid and answered 200', async () => {
    const response = await post(good);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });

    expect(received).toHaveLength(1);
    const { authorization, message } = received[0];
    expect(authorization).toBe('Bearer test-key');
    expect(message.from.email).toBe('sender@example.com');
    expect(message.personalizations[0].to).toEqual([{ email: 'inbox@example.com' }]);
    expect(message.personalizations[0].cc).toEqual([{ email: 'copy@example.com' }]);
    // a reply goes to the visitor
    expect(message.reply_to.email).toBe('visitor@example.com');
    expect(message.subject).toContain('Test Visitor');
    const [text, html] = message.content;
    expect(text.value).toContain('Message: Hello <b>there</b>');
    // no country code on the form is a +1 number
    expect(text.value).toContain('Phone: +1 (502) 498-4212');
    // what the visitor typed is never markup in the HTML part
    expect(html.value).toContain('Hello &lt;b&gt;there&lt;/b&gt;');
    expect(html.value).not.toContain('<b>there');
  });

  test('a missing or malformed field is a 400 and nothing is sent', async () => {
    for (const bad of [{ ...good, 'First Name': '' }, { ...good, Phone: '12345' }, { ...good, email: 'name@localhost' }]) {
      const response = await post(bad);
      expect(response.status).toBe(400);
      expect((await response.json()).success).toBe(false);
    }
    expect(received).toHaveLength(0);
  });

  test('the message is optional: without one the email has no Message row', async () => {
    expect((await post({ ...good, Message: '' })).status).toBe(200);
    expect(received[0].message.content[0].value).not.toContain('Message');
    received.length = 0;
  });

  test('another country\'s number is accepted with its code, and an unknown code refused', async () => {
    expect((await post({ ...good, 'Country Code': '+44', Phone: '20 7946 0958' })).status).toBe(200);
    expect(received[0].message.content[0].value).toContain('Phone: +44 20 7946 0958');
    // ten digits is the rule for +1 only
    expect((await post({ ...good, 'Country Code': '+1', Phone: '20 7946' })).status).toBe(400);
    expect((await post({ ...good, 'Country Code': '+999', Phone: '20 7946 0958' })).status).toBe(400);
    expect((await post({ ...good, 'Country Code': '+44', Phone: '123' })).status).toBe(400);
    expect(received).toHaveLength(1);
  });

  test('a filled honeypot is told all is well and nothing is sent', async () => {
    const response = await post({ ...good, _honey: 'http://spam.example' });
    expect(response.status).toBe(200);
    expect(received).toHaveLength(0);
  });

  test('a send SendGrid refuses is a 502, without SendGrid\'s reason', async () => {
    stubStatus = 403;
    const response = await post(good);
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.message).not.toContain('verified');
  });

  test('an oversized body, another content type and another method are refused', async () => {
    expect((await post({ ...good, Message: 'x'.repeat(20000) })).status).toBe(413);
    expect((await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(415);
    const get = await fetch(URL_);
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    expect(received).toHaveLength(0);
  });

  test('with JavaScript off the form\'s own POST gets a page', async () => {
    const response = await post(good, { accept: 'text/html' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain('Thank you');
  });

  test('contact.js itself is not served', async () => {
    expect((await fetch(`http://localhost:${PORT}/contact.js`)).status).toBe(404);
  });
});
