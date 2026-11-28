"use strict";
// Registering an address that already owns a contact in the study must answer
// with the documented client error and must not create a second participant.
// The pilot saw this as a bare 500 "Ответ сервера не подтверждён" on the
// registration tab; recovery by e-mailed code must stay working next to it.
const {test} = require("node:test"), assert = require("node:assert/strict"), {randomBytes} = require("node:crypto");
const {postgresFixture} = require("./postgres-fixture.js"), {stageSetup} = require("./participant-enrollment-fixture.js");
const {PostgresParticipantRegistration} = require("../dist/src/adapters/postgres/participant-registration.js");
const {ContactTokenVault} = require("../dist/src/adapters/security/contact-token-vault.js");
const token = () => randomBytes(32).toString("base64url");
const body = (email, password) => ({email, password, contact_notice_version: "personal-data-consent-2026-11-24", accept_contact_notice: true});
test("PostgreSQL registration: a known address is refused with a client error, not an unhandled 500", async t => {
  const f = await postgresFixture({runtimePoolSize: 2}); t.after(() => f.close());
  const x = await stageSetup(f), sent = [];
  const registration = new PostgresParticipantRegistration(f.runtime, new ContactTokenVault(randomBytes(32)), undefined, false, undefined,
    {send: async message => {sent.push(message);}});
  const email = "duplicate.participant@example.test";
  await registration.direct(x.invite.invite_token, body(email, "synthetic first password"), token());
  const count = async () => (await f.admin.query("SELECT count(*)::int AS n FROM pedpsy.participant_contacts WHERE email_key=$1", [email])).rows[0].n;
  assert.equal(await count(), 1);
  await assert.rejects(registration.direct(x.invite.invite_token, body(email, "synthetic other password"), token()),
    e => e.status === 409 && e.code === "EMAIL_ALREADY_REGISTERED");
  // Nothing was written for the second attempt: same single contact, same login.
  assert.equal(await count(), 1);
  assert.match((await registration.login({email, password: "synthetic first password"})).token, /^[A-Za-z0-9_-]{43}$/);
  // Password recovery is untouched by the duplicate refusal.
  assert.deepEqual(await registration.forgotPassword("", {email}, token(), ""), {status: "accepted"});
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, email);
});
