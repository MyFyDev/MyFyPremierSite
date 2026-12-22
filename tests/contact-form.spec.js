import { test, expect } from '@playwright/test';

/*
 * The contact form's submit button spins while the request is in flight and
 * stops when it settles -- however it settles.
 *
 * The endpoint is always stubbed here: a test run must never send a real
 * enquiry. The endpoint itself is tested in contact-endpoint.spec.js.
 * Each stub holds its response until released, so the in-flight state can be
 * asserted without racing the network.
 */
const ENDPOINT = '**/v1/contact';

async function fill(page) {
  await page.goto('/contact-us.html');
  await page.getByLabel('First Name').fill('Test');
  await page.getByLabel('Last Name').fill('Visitor');
  await page.locator('#f-phone').fill('5024984212');
  await page.getByLabel('Email').fill('test@example.com');
  await page.getByLabel('Message').fill('Hello');
}

// Stubs the endpoint and returns a function that lets the held response go.
async function stub(page, respond) {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(ENDPOINT, async route => {
    await held;
    await respond(route);
  });
  return release;
}

const outcomes = [
  {
    name: 'success',
    respond: route => route.fulfill({ json: { success: true, message: 'ok' } }),
    message: /Thank you/,
    error: false
  },
  {
    name: 'a rejected submission',
    respond: route => route.fulfill({ status: 502, json: { success: false, message: 'nope' } }),
    message: /couldn’t send/,
    error: true
  },
  {
    name: 'a server error',
    respond: route => route.fulfill({ status: 500, body: 'oops' }),
    message: /couldn’t send/,
    error: true
  },
  {
    name: 'a network failure',
    respond: route => route.abort(),
    message: /couldn’t send/,
    error: true
  }
];

for (const outcome of outcomes) {
  test(`button spins until the request settles: ${outcome.name}`, async ({ page }) => {
    const release = await stub(page, outcome.respond);
    await fill(page);

    const button = page.getByRole('button', { name: 'Request Private Consultation' });
    const status = page.locator('.form-status');
    const width = (await button.boundingBox()).width;

    await button.click();

    await expect(button).toHaveClass(/is-loading/);
    await expect(button).toBeDisabled();
    await expect(status).toBeHidden();
    // The spinner replaces the label without resizing the button.
    expect((await button.boundingBox()).width).toBe(width);
    // Still on the page: the form's own POST did not happen.
    await expect(page).toHaveURL(/contact-us/);

    release();

    await expect(button).not.toHaveClass(/is-loading/);
    await expect(button).toBeEnabled();
    await expect(status).toHaveText(outcome.message);
    if (outcome.error) {
      await expect(status).toHaveClass(/is-error/);
      // Nothing typed is lost on failure.
      await expect(page.getByLabel('Message')).toHaveValue('Hello');
    } else {
      await expect(page.getByLabel('Message')).toHaveValue('');
    }
  });
}

test('required fields carry an asterisk and the phone box shows the US flag', async ({ page }) => {
  await page.goto('/contact-us.html');
  const fields = page.locator('.contact-form .field');
  for (const field of await fields.all()) {
    const required = await field.locator('input[required], textarea[required]').count() > 0;
    await expect(field.locator('label .req')).toHaveCount(required ? 1 : 0);
  }
  // first name, last name, phone, email, message
  await expect(page.locator('.contact-form .req')).toHaveCount(5);
  await expect(page.getByLabel('Message')).toHaveAttribute('required', /.*/);
  const flag = await page.locator('.phone-flag').evaluate(el => getComputedStyle(el).backgroundImage);
  expect(flag).toContain('flag-us.svg');
  const response = await page.request.get('/assets/img/flag-us.svg');
  expect(response.status()).toBe(200);
});

test.describe('the phone field\'s country list', () => {
  const rotation = caret => caret.evaluate(el => getComputedStyle(el).transform);

  test('the caret points down while closed and up while open', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/contact-us.html');
    const button = page.locator('.phone-country');
    const caret = page.locator('.phone-caret');
    const panel = page.locator('.phone-countries');

    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(panel).toBeHidden();
    expect(await rotation(caret)).toBe('none');

    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(panel).toBeVisible();
    // rotate(180deg)
    expect(await rotation(caret)).toBe('matrix(-1, 0, 0, -1, 0, 0)');
    await expect(page.getByRole('option', { name: /United States/ })).toHaveAttribute('aria-selected', 'true');

    // closes by the button, by Escape and by a click elsewhere
    await button.click();
    await expect(panel).toBeHidden();
    expect(await rotation(caret)).toBe('none');
    await button.click();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await button.click();
    // somewhere the open list does not cover
    await page.getByLabel('First Name').click();
    await expect(panel).toBeHidden();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  test('choosing a country changes the code, the flag and what the field accepts', async ({ page }) => {
    await page.goto('/contact-us.html');
    const phone = page.locator('#f-phone');
    await page.locator('.phone-country').click();
    await page.getByLabel('Search countries').fill('united k');
    await page.keyboard.press('Enter');

    await expect(page.locator('.phone-countries')).toBeHidden();
    await expect(page.locator('input[name="Country Code"]')).toHaveValue('+44');
    await expect(page.locator('.phone-country')).toHaveAttribute('aria-label', 'Country code: United Kingdom +44');
    await expect(page.locator('.phone-flag')).toHaveAttribute('data-flag', '\u{1F1EC}\u{1F1E7}');
    await expect(phone).toBeFocused();
    // not reformatted as a US number, and valid at a length a US number is not
    await phone.fill('2079460958123');
    await expect(phone).toHaveValue('2079460958123');
    expect(await phone.evaluate(el => el.checkValidity())).toBe(true);

    // back to +1: ten digits, formatted
    await page.locator('.phone-country').click();
    await page.getByRole('option', { name: /^Canada/ }).click();
    await expect(page.locator('input[name="Country Code"]')).toHaveValue('+1');
    await expect(phone).toHaveValue('(207) 946-0958');
  });

  test('the country code is sent with the form', async ({ page }) => {
    let body = '';
    await page.route(ENDPOINT, route => { body = route.request().postData(); return route.fulfill({ json: { success: true, message: 'ok' } }); });
    await fill(page);
    await page.locator('.phone-country').click();
    await page.getByLabel('Search countries').fill('+52');
    await page.getByRole('option', { name: /Mexico/ }).click();
    await page.locator('#f-phone').fill('5512345678');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();
    await expect(page.locator('.form-status')).toHaveText(/Thank you/);
    const sent = new URLSearchParams(body);
    expect(sent.get('Country Code')).toBe('+52');
    expect(sent.get('Phone')).toBe('5512345678');
    // the form is back to the US after a sent message
    await expect(page.locator('input[name="Country Code"]')).toHaveValue('+1');
    await expect(page.locator('.phone-flag')).not.toHaveAttribute('data-flag');
  });
});

test.describe('field problems', () => {
  const RED = 'rgb(164, 36, 59)';
  const errors = page => page.locator('.contact-form .field-error');
  const border = locator => locator.evaluate(el => getComputedStyle(el).borderTopColor);

  test('visiting a required field and leaving it empty reports nothing', async ({ page }) => {
    await page.goto('/contact-us.html');
    for (const label of ['First Name', 'Last Name', 'Email']) {
      await page.getByLabel(label).focus();
      await page.getByLabel(label).blur();
    }
    await page.locator('#f-phone').focus();
    await page.locator('#f-phone').blur();
    await expect(errors(page)).toHaveCount(0);
    await expect(page.locator('.contact-form .is-invalid')).toHaveCount(0);
  });

  test('submitting with required fields empty marks each of them and sends nothing', async ({ page }) => {
    let requests = 0;
    await page.route(ENDPOINT, route => { requests++; return route.fulfill({ json: { success: true } }); });
    await page.goto('/contact-us.html');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();

    await expect(errors(page)).toHaveText([
      'Enter a first name.', 'Enter a last name.', 'Enter a phone number.', 'Enter an email address.', 'Enter a message.'
    ]);
    await expect(page.locator('.field', { has: page.getByLabel('Message') })).toHaveClass(/is-invalid/);
    const first = page.getByLabel('First Name');
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute('aria-invalid', 'true');
    await expect(first).toHaveAttribute('aria-describedby', 'f-first-error');
    expect(await border(page.getByLabel('Last Name'))).toBe(RED);
    expect(await border(page.locator('#f-phone'))).toBe(RED);
    await expect(errors(page).first().locator('svg')).toBeVisible();
    expect(await errors(page).first().evaluate(el => getComputedStyle(el).color)).toBe(RED);
    expect(requests).toBe(0);

    // a report goes away as soon as its field is right
    await first.fill('Test');
    await expect(errors(page)).toHaveCount(4);
    await expect(first).not.toHaveAttribute('aria-invalid', /.*/);
  });

  test('an email address or phone number in the wrong format is reported on leaving the field', async ({ page }) => {
    await page.goto('/contact-us.html');
    const email = page.getByLabel('Email');
    await email.fill('name@localhost');
    await email.blur();
    await expect(errors(page)).toHaveText(['Enter an email address like name@example.com.']);
    expect(await border(email)).toBe(RED);

    const phone = page.locator('#f-phone');
    await phone.fill('50249');
    await phone.blur();
    await expect(errors(page)).toHaveText(['Enter a valid phone number.', 'Enter an email address like name@example.com.']);

    await email.fill('name@example.com');
    await phone.fill('5024984212');
    await expect(errors(page)).toHaveCount(0);
  });

  test('pressing submit straight from a badly formatted field still submits: every problem is reported', async ({ page }) => {
    await page.goto('/contact-us.html');
    // focus is still in the field when the button is pressed
    await page.getByLabel('Email').fill('nope');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();
    await expect(errors(page)).toHaveText([
      'Enter a first name.', 'Enter a last name.', 'Enter a phone number.', 'Enter an email address like name@example.com.', 'Enter a message.'
    ]);
  });

  test('a form with a badly formatted field, or with no message, is not sent', async ({ page }) => {
    let requests = 0;
    await page.route(ENDPOINT, route => { requests++; return route.fulfill({ json: { success: true } }); });
    await fill(page);
    await page.getByLabel('Message').fill('');
    await page.getByLabel('Email').fill('nope');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();
    await expect(errors(page)).toHaveText(['Enter an email address like name@example.com.', 'Enter a message.']);
    expect(requests).toBe(0);

    await page.getByLabel('Email').fill('test@example.com');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();
    await expect(errors(page)).toHaveText(['Enter a message.']);
    expect(requests).toBe(0);

    // spaces alone are not a message
    await page.getByLabel('Message').fill('   ');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();
    await expect(errors(page)).toHaveText(['Enter a message.']);
    expect(requests).toBe(0);

    await page.getByLabel('Message').fill('Hello');
    await page.getByRole('button', { name: 'Request Private Consultation' }).click();
    await expect(page.locator('.form-status')).toContainText('Thank you');
    expect(requests).toBe(1);
    // the reset after a successful send leaves no reports behind
    await expect(errors(page)).toHaveCount(0);
  });
});

test('the country search box shows a magnifying glass', async ({ page }) => {
  await page.goto('/contact-us.html');
  await page.locator('.phone-country').click();
  const icon = page.locator('.phone-search-icon');
  await expect(icon).toBeVisible();
  const [iconBox, inputBox] = [await icon.boundingBox(), await page.locator('.phone-search').boundingBox()];
  // inside the box, at its left, with the text starting after it
  expect(iconBox.x).toBeGreaterThan(inputBox.x);
  expect(iconBox.x + iconBox.width).toBeLessThan(inputBox.x + 40);
  const padding = await page.locator('.phone-search').evaluate(el => parseFloat(getComputedStyle(el).paddingLeft));
  expect(inputBox.x + padding).toBeGreaterThanOrEqual(iconBox.x + iconBox.width);
});
