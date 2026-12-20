"use strict";
// HTTP surface of the statblank reference bank (migration 161 + library API):
// researcher/staff realms query the quarantine catalogue, inputs are
// validated at the facade, reads return the digest-pinned text. Synthetic
// rows only — the real 3,479-row import runs through the importer script.
const {test} = require("node:test"), assert = require("node:assert/strict"), {createHash, randomBytes} = require("node:crypto");
const {postgresFixture} = require("./postgres-fixture.js"), {stageSetup} = require("./participant-enrollment-fixture.js");
const {workspaceFixture, headers} = require("./workspace-fixture.js");
const {csrfFor} = require("../storage/access.js");

const CONTENT = "## Описание\n\nСинтетический текст банковской записи. " + "Текст описания. ".repeat(60);
async function seedBank(f) {
  const rows = [
    {slug: "bank-api-burnout-22", title: "Опросник выгорания, 22 утверждения", category: "Стресс и копинг", authors: "Тестовый автор, 2018", year: "2018", questions: "22", scales: "3"},
    {slug: "bank-api-anxiety-20", title: "Шкала тревожности, 20 утверждений", category: "Эмоции и состояния", authors: null, year: null, questions: null, scales: null},
  ];
  for (const row of rows) {
    const content = CONTENT + "\n\nslug: " + row.slug + "\n";
    await f.admin.query(
      "INSERT INTO pedpsy.statblank_bank(slug,title,category,authors,year,questions,scales,source_url,content_sha256,content_md,imported_at_ms)" +
      " VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [row.slug, row.title, row.category, row.authors, row.year, row.questions, row.scales,
        "https://statblank.com/metodiki/" + row.slug, createHash("sha256").update(content, "utf8").digest("hex"), content, Date.now()]);
  }
  return rows;
}
function setup(fn) {return async t => {const f = await postgresFixture({runtimePoolSize: 3}); t.after(() => f.close()); await fn(f, await stageSetup(f), t);};}

test("statblank bank HTTP: researcher searches, filters and reads digest-pinned text", setup(async (f, x, t) => {
  const rows = await seedBank(f);
  const w = workspaceFixture(f, undefined, {contactKey: randomBytes(32), passports: true, consents: true, admissions: true, workbench: true, library: true});
  t.after(() => w.app.close());
  const researchHeaders = {...headers, cookie: "pedpsy_researcher_demo=" + x.r.session.token, "x-pedpsy-csrf": csrfFor(x.r.session.token)};
  const found = await w.app.inject({url: "/api/v2/researcher/statblank-bank?q=" + encodeURIComponent("выгорания") + "&limit=20", headers: researchHeaders});
  assert.equal(found.statusCode, 200);
  assert.deepEqual(found.json().map(r => r.slug), ["bank-api-burnout-22"]);
  const byCategory = await w.app.inject({url: "/api/v2/researcher/statblank-bank?category=" + encodeURIComponent("Эмоции и состояния") + "&limit=20", headers: researchHeaders});
  assert.equal(byCategory.statusCode, 200);
  assert.deepEqual(byCategory.json().map(r => r.slug), ["bank-api-anxiety-20"]);
  const empty = await w.app.inject({url: "/api/v2/researcher/statblank-bank?limit=20", headers: researchHeaders});
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.json().length, 2, "empty query lists all seeded rows");
  const entry = await w.app.inject({url: "/api/v2/researcher/statblank-bank/bank-api-anxiety-20", headers: researchHeaders});
  assert.equal(entry.statusCode, 200);
  const body = entry.json();
  assert.equal(body.title, rows[1].title);
  assert.equal(body.content_sha256, createHash("sha256").update(CONTENT + "\n\nslug: bank-api-anxiety-20\n", "utf8").digest("hex"));
  assert.ok(body.content_md.startsWith("## Описание"));
}));

test("statblank bank HTTP: staff realm reads it; inputs and foreign realms are refused", setup(async (f, x, t) => {
  await seedBank(f);
  const w = workspaceFixture(f, undefined, {contactKey: randomBytes(32), passports: true, consents: true, admissions: true, workbench: true, library: true});
  t.after(() => w.app.close());
  const staffHeaders = {...headers, cookie: "pedpsy_staff_demo=" + x.staff.session.token, "x-pedpsy-csrf": csrfFor(x.staff.session.token)};
  const staffList = await w.app.inject({url: "/api/v2/staff/statblank-bank?limit=5", headers: staffHeaders});
  assert.equal(staffList.statusCode, 200);
  assert.ok(staffList.json().length >= 1, "staff sees the quarantine catalogue");
  const researchHeaders = {...headers, cookie: "pedpsy_researcher_demo=" + x.r.session.token, "x-pedpsy-csrf": csrfFor(x.r.session.token)};
  const badLimit = await w.app.inject({url: "/api/v2/researcher/statblank-bank?limit=0", headers: researchHeaders});
  assert.equal(badLimit.statusCode, 400);
  assert.equal(badLimit.json().error, "INVALID_REQUEST");
  const bigLimit = await w.app.inject({url: "/api/v2/researcher/statblank-bank?limit=201", headers: researchHeaders});
  assert.equal(bigLimit.statusCode, 400);
  const unknownParam = await w.app.inject({url: "/api/v2/researcher/statblank-bank?sort=title", headers: researchHeaders});
  assert.equal(unknownParam.statusCode, 400);
  const badSlug = await w.app.inject({url: "/api/v2/researcher/statblank-bank/Нет-Такого", headers: researchHeaders});
  assert.equal(badSlug.statusCode, 404);
  assert.equal(badSlug.json().error, "NOT_AVAILABLE");
  const missingSlug = await w.app.inject({url: "/api/v2/researcher/statblank-bank/bank-api-missing", headers: researchHeaders});
  assert.equal(missingSlug.statusCode, 404);
  const anonymous = await w.app.inject({url: "/api/v2/researcher/statblank-bank?limit=5", headers});
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error, "AUTH_REQUIRED");
}));
