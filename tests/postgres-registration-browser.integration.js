"use strict";
// Browser acceptance for direct registration: possession of the group link,
// an email and the chosen password creates the account immediately. No e-mail
// confirmation code is involved; the code is reserved for password reset.
const {test} = require("node:test"), assert = require("node:assert/strict"), {randomBytes} = require("node:crypto");
const {postgresFixture} = require("./postgres-fixture.js"), {workspaceFixture} = require("./workspace-fixture.js");
const {chromeFixture} = require("./browser-fixture.js"), {stageSetup} = require("./participant-enrollment-fixture.js");
async function scope(t) {
  const f = await postgresFixture({runtimePoolSize:3}), x = await stageSetup(f);
  const w = workspaceFixture(f, undefined, {contactKey:randomBytes(32), passports:true, consents:true, admissions:true, workbench:true, library:true});
  let browser;
  t.after(async () => {await browser?.close(); await w.app.close(); await f.close();});
  await w.app.listen({host:"127.0.0.1", port:4174});
  browser = await chromeFixture("http://127.0.0.1:4174/health");
  return {f, x, browser};
}
test("registration browser: group link + email + password signs in without a code", {timeout:120000}, async t => {
  const {x, browser} = await scope(t);
  const email = "browser.direct@example.test", password = "Synthetic-Direct-2026!x";
  const page = await browser.tab("http://127.0.0.1:4174/workspace#join=" + x.invite.invite_token);
  await page.wait("document.getElementById('participant-register-form') && !document.getElementById('participant-signin').disabled");
  assert.equal(await page.evaluate("Boolean(document.getElementById('resume-code'))"), true);
  assert.equal(await page.evaluate("document.getElementById('resume-code').hidden"), true);
  await page.evaluate(`document.getElementById('registration-email').value=${JSON.stringify(email)};document.getElementById('registration-password').value=${JSON.stringify(password)};document.getElementById('contact-approval').checked=true;document.getElementById('participant-register-form').requestSubmit();`);
  await page.wait("document.getElementById('participant-stage-list')");
  assert.equal(await page.evaluate("document.getElementById('confirmation-box')?.hidden ?? true"), true);
  assert.equal(await page.evaluate("document.getElementById('message').textContent.includes('Аккаунт создан')"), true);
  // After sign-out the same card keeps the study name, but registration stays
  // link-only: the tabs are hidden and the login form is shown.
  await page.evaluate("document.getElementById('participant-logout').click()");
  // The sign-out handler renders the form inside its own busy scope; wait until
  // it has finished, otherwise the next submit is ignored while busy.
  await page.wait("!document.getElementById('participant-login-form').hidden && !document.getElementById('participant-signin').disabled");
  assert.equal(await page.evaluate("document.getElementById('join-title').textContent"), x.design.title);
  assert.equal(await page.evaluate("document.getElementById('entry-tabs').hidden"), true);
  // The same account signs back in and its session survives a reload.
  await page.evaluate(`document.getElementById('participant-email').value=${JSON.stringify(email)};document.getElementById('participant-password').value=${JSON.stringify(password)};document.getElementById('participant-login-form').requestSubmit();`);
  await page.wait("document.getElementById('participant-stage-list')");
  await page.reload("document.getElementById('participant-stage-list')");
});
// A tab that signed in elsewhere loses the registration cookie: the next
// registration submit must refresh the pending token itself instead of failing
// with a bare CSRF refusal ("Операция не выполнена").
test("registration browser: the register tab survives a cleared pending cookie", {timeout:120000}, async t => {
  const {x, browser} = await scope(t);
  const email = "browser.after.signin@example.test", password = "Synthetic-Direct-2026!y";
  const page = await browser.tab("http://127.0.0.1:4174/workspace#join=" + x.invite.invite_token);
  await page.wait("document.getElementById('participant-register-form') && !document.getElementById('participant-signin').disabled");
  // A sign-in elsewhere clears the registration cookie and rotates the pending
  // token, so the token this page still holds is stale.
  await page.evaluate("document.cookie='pedpsy_registration_demo=; Path=/; Max-Age=0'");
  await page.evaluate(`document.getElementById('registration-email').value=${JSON.stringify(email)};document.getElementById('registration-password').value=${JSON.stringify(password)};document.getElementById('contact-approval').checked=true;document.getElementById('participant-register-form').requestSubmit();`);
  await page.wait("document.getElementById('participant-stage-list')");
  assert.equal(await page.evaluate("document.getElementById('message').textContent.includes('Аккаунт создан')"), true);
});
