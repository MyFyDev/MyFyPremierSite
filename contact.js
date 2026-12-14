/*
 * POST /v1/contact -- the contact form's own endpoint.
 *
 * The form used to post straight from the browser to FormSubmit, which was
 * slow (the page gave up after 20 seconds) and could refuse a message for
 * reasons the visitor could do nothing about. Now the browser posts here and
 * this server sends one plain email through SendGrid's v3 API: the same
 * account and sender address the auth server uses (SENDGRID_API_KEY,
 * SENDGRID_EMAIL_ADDRESS). No template and no SDK: the message is for people
 * inside the company, and one HTTPS request is all the API needs.
 *
 * The answer is the outcome: 200 only once SendGrid has accepted the message.
 * Nothing is queued, so a failed send is a 502 and the page asks the visitor
 * to try again or call.
 *
 *   CONTACT_TO        who receives it (comma-separated)   required
 *   CONTACT_CC        copied in (comma-separated)         optional
 *   SENDGRID_API_URL  the API's address; the tests point it at a stand-in
 */
import fs from 'node:fs';
import path from 'node:path';
import logging from 'utilities/logging';

const MAX_BODY_BYTES = 16 * 1024;
const SEND_TIMEOUT_MS = 10000;
// The reverse proxy passes TLS through, so every visitor arrives from the
// proxy's address and there is no per-visitor limit to keep. This caps the
// whole endpoint instead: far above real enquiry volume, low enough that a
// script cannot use it to flood the inbox or the SendGrid account.
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 30;
const sent = [];

// The dialling codes the form's country list offers (the same file the page
// loads): a code that is not one of them is refused.
const DIAL_CODES = new Set(
  JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'assets/data/country-codes.json'), 'utf8')).map(c => `+${c.d}`)
);

const FIELDS = [
  { name: 'First Name', max: 100 },
  { name: 'Last Name', max: 100 },
  // validated together with the country code, in validate()
  { name: 'Phone', max: 30 },
  { name: 'email', label: 'Email', max: 254, test: v => /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/.test(v), problem: 'must be a valid email address' },
  { name: 'Message', max: 5000, optional: true }
];

const list = value => String(value || '').split(',').map(s => s.trim()).filter(Boolean);
const escapeHtml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// -> { values } or { problems: [...] }
export function validate(params) {
  const values = {};
  const problems = [];
  for (const field of FIELDS) {
    const label = field.label || field.name;
    const value = String(params.get(field.name) || '').trim();
    if (!value) { if (!field.optional) problems.push(`${label} is required`); }
    else if (value.length > field.max) problems.push(`${label} is too long`);
    else if (field.test && !field.test(value)) problems.push(`${label} ${field.problem}`);
    values[label] = value;
  }
  // The country code is the form's hidden field; a form without one (an older
  // copy of the page) is a +1 number. +1 numbers are exactly 10 digits, any
  // other 4 to 14, and the email shows the two together.
  const code = String(params.get('Country Code') || '+1').trim();
  const digits = values.Phone.replace(/\D/g, '');
  if (!DIAL_CODES.has(code)) problems.push('Country Code is not one the form offers');
  else if (values.Phone && code === '+1' && digits.length !== 10) problems.push('Phone must be a 10-digit phone number');
  else if (values.Phone && code !== '+1' && (digits.length < 4 || digits.length > 14)) problems.push('Phone must be 4 to 14 digits');
  else if (values.Phone) values.Phone = `${code} ${values.Phone}`;
  return problems.length ? { problems } : { values };
}

// The SendGrid v3 mail/send body for one enquiry.
export function buildMessage(values, env = process.env) {
  const name = `${values['First Name']} ${values['Last Name']}`;
  // a field left empty (the message is optional) has no row
  const rows = Object.entries(values).filter(([, v]) => v);
  const cc = list(env.CONTACT_CC);
  return {
    personalizations: [{
      to: list(env.CONTACT_TO).map(email => ({ email })),
      ...(cc.length ? { cc: cc.map(email => ({ email })) } : {})
    }],
    from: { email: env.SENDGRID_EMAIL_ADDRESS, name: 'MyFy Premier website' },
    // a reply goes to the visitor, not to the sending address
    reply_to: { email: values.Email, name },
    subject: `MyFy Premier: contact form message from ${name}`,
    content: [
      { type: 'text/plain', value: rows.map(([k, v]) => `${k}: ${v}`).join('\n') },
      {
        type: 'text/html',
        value: '<table cellpadding="6" style="font-family:sans-serif;font-size:14px;border-collapse:collapse">'
          + rows.map(([k, v]) => `<tr><th align="left" valign="top">${escapeHtml(k)}</th><td style="white-space:pre-wrap">${escapeHtml(v)}</td></tr>`).join('')
          + '</table>'
      }
    ]
  };
}

async function sendThroughSendGrid(message, env = process.env) {
  const response = await fetch(env.SENDGRID_API_URL || 'https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.SENDGRID_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
  });
  if (!response.ok) {
    // SendGrid's reason (a bad key, an unverified sender) and never the message
    const reason = (await response.text().catch(() => '')).slice(0, 300);
    throw new Error(`SendGrid answered ${response.status}: ${reason}`);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) return reject(Object.assign(new Error('too large'), { status: 413 }));
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const PAGE = (title, text) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
  + `<body style="font-family:sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem"><h1>${title}</h1><p>${text}</p><p><a href="/contact-us.html">Back to the contact page</a></p>`;

// The page's script asks for JSON; a browser with JavaScript off posts the
// form itself and gets a small page.
function answer(req, res, status, message) {
  const ok = status < 400;
  const json = /application\/json/.test(req.headers.accept || '');
  const body = json
    ? JSON.stringify({ success: ok, message })
    : PAGE(ok ? 'Thank you' : 'We couldn’t send your message', escapeHtml(message));
  res.writeHead(status, {
    'content-type': json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

const THANKS = 'Thank you. A Premier specialist will be in touch shortly.';
const SORRY = 'We couldn’t send your message. Please try again, or call 502-498-4212 ext 1000.';

export async function handleContact(req, res, env = process.env) {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' });
    return res.end('Method Not Allowed');
  }
  if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers['content-type'] || '')) {
    return answer(req, res, 415, 'Send the form as application/x-www-form-urlencoded.');
  }
  if (!env.SENDGRID_API_KEY || !env.SENDGRID_EMAIL_ADDRESS || !list(env.CONTACT_TO).length) {
    logging.error('Contact form: SENDGRID_API_KEY, SENDGRID_EMAIL_ADDRESS or CONTACT_TO is not set; nothing can be sent.');
    return answer(req, res, 503, SORRY);
  }

  let params;
  try {
    params = new URLSearchParams(await readBody(req));
  } catch (e) {
    return answer(req, res, e.status || 400, e.status === 413 ? 'That message is too long.' : SORRY);
  }

  // The honeypot is invisible to people. A bot that fills it in is told all
  // is well and nothing is sent.
  if (params.get('_honey')) return answer(req, res, 200, THANKS);

  const { values, problems } = validate(params);
  if (problems) return answer(req, res, 400, `${problems.join('. ')}.`);

  const now = Date.now();
  while (sent.length && sent[0] <= now - RATE_WINDOW_MS) sent.shift();
  if (sent.length >= RATE_MAX) {
    logging.warn(`Contact form: ${RATE_MAX} messages in ${RATE_WINDOW_MS / 60000} minutes; refusing more for now.`);
    return answer(req, res, 429, SORRY);
  }
  sent.push(now);

  try {
    await sendThroughSendGrid(buildMessage(values, env), env);
  } catch (e) {
    // the reason, never what the visitor wrote
    logging.error(`Contact form: send failed: ${e.message}`);
    return answer(req, res, 502, SORRY);
  }
  logging.info('Contact form: message sent.');
  return answer(req, res, 200, THANKS);
}

export default handleContact;
