"use strict";
// The participant session carries the person's own display code (шифр) for the
// session menu. It is read through one definer function scoped to the current
// session actor; the runtime role keeps no direct SELECT on participants and
// never sees somebody else's code.
const {test} = require("node:test"), assert = require("node:assert/strict");
const {postgresFixture} = require("./postgres-fixture.js"), {stageSetup} = require("./participant-enrollment-fixture.js");
test("PostgreSQL participant session exposes its own display code only", async t => {
  const f = await postgresFixture({runtimePoolSize: 2}); t.after(() => f.close());
  const x = await stageSetup(f);
  const own = await x.gateway.session(x.session.token);
  const row = (await f.admin.query("SELECT display_code FROM pedpsy.participants WHERE id=$1", [x.identity.participant_id])).rows[0];
  assert.equal(own.code, row.display_code);
  assert.match(own.code, /^P-[A-F0-9]{32}$/);
  // The runtime role still cannot read the participant table directly.
  await assert.rejects(f.runtime.query("SELECT display_code FROM pedpsy.participants LIMIT 1"), e => e.code === "42501");
});
