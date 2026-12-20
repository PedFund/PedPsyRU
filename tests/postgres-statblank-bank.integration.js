"use strict";
// Migration 161: the statblank reference bank is a quarantine catalogue of
// parsed method descriptions. Default-deny table (RLS, no grants); reads go
// through SECURITY DEFINER functions gated by the researcher/staff identity
// with the standard metadata audit; content is pinned by a sha256 digest.
// Synthetic entries only here — the real 3,479-row import runs through
// scripts/import-statblank-bank.mjs against the schema-owner connection.
const {test} = require("node:test"), assert = require("node:assert/strict"), {createHash} = require("node:crypto");
const {postgresFixture} = require("./postgres-fixture.js"), {stageSetup} = require("./participant-enrollment-fixture.js");

const CONTENT = "## Описание\n\nСинтетический текст методики для проверки карантина банка. " + "Текст описания. ".repeat(60);
const entries = [
  {slug: "test-anxiety-scale-20", title: "Шкала тестовой тревожности, 20 утверждений", category: "Эмоции и состояния",
    authors: "Тестовый автор, 2020", year: "2020", questions: "20", scales: "2"},
  {slug: "test-burnout-survey-22", title: "Опросник выгорания, 22 утверждения", category: "Стресс и копинг",
    authors: "Другой автор, 2018", year: "2018", questions: "22", scales: "3"},
  {slug: "test-coping-48", title: "Копинг-опросник, 48 утверждений", category: null,
    authors: null, year: null, questions: null, scales: null},
];
function contentFor(slug) {return CONTENT + "\n\nslug: " + slug + "\n";}
function setup(fn) {return async t => {const f = await postgresFixture({runtimePoolSize: 3}); t.after(() => f.close()); await fn(f, await stageSetup(f));};}
async function seedBank(f) {
  for (const entry of entries) {
    const content = contentFor(entry.slug);
    await f.admin.query(
      "INSERT INTO pedpsy.statblank_bank(slug,title,category,authors,year,questions,scales,source_url,content_sha256,content_md,imported_at_ms)" +
      " VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [entry.slug, entry.title, entry.category, entry.authors, entry.year, entry.questions, entry.scales,
        "https://statblank.com/metodiki/" + entry.slug, createHash("sha256").update(content, "utf8").digest("hex"), content, Date.now()]);
  }
}
function researcherHash(x) {return "sha256:" + createHash("sha256").update(x.r.session.token).digest("hex");}

test("statblank bank: the table is default-deny and only the search/read functions answer", setup(async (f, x) => {
  await seedBank(f);
  await assert.rejects(f.runtime.query("SELECT count(*) n FROM pedpsy.statblank_bank"), e => e.code === "42501",
    "the runtime role has no direct grant on the quarantine table");
  await assert.rejects(f.runtime.query("SELECT pedpsy.statblank_bank_search('',NULL,10) data"),
    e => e.code === "42501", "search without a session is refused");
  await assert.rejects(f.runtime.query("SELECT pedpsy.statblank_bank_read('test-anxiety-scale-20') data"),
    e => e.code === "42501", "read without a session is refused");
}));

test("statblank bank: researcher search finds entries by title, authors and filters by category", setup(async (f, x) => {
  await seedBank(f);
  const session = researcherHash(x);
  const found = await f.withSession(async client =>
    (await client.query("SELECT pedpsy.statblank_bank_search($1,$2,$3) data", ["выгорания", null, 50])).rows[0].data, session);
  assert.deepEqual(found.map(r => r.slug), ["test-burnout-survey-22"], "russian stemming finds the burnout entry");
  const byAuthor = await f.withSession(async client =>
    (await client.query("SELECT pedpsy.statblank_bank_search($1,$2,$3) data", ["Тестовый автор", null, 50])).rows[0].data, session);
  assert.deepEqual(byAuthor.map(r => r.slug), ["test-anxiety-scale-20"], "author substring search works");
  const byCategory = await f.withSession(async client =>
    (await client.query("SELECT pedpsy.statblank_bank_search($1,$2,$3) data", ["", "Эмоции и состояния", 50])).rows[0].data, session);
  assert.deepEqual(byCategory.map(r => r.slug), ["test-anxiety-scale-20"], "category filter keeps only matching rows");
  const empty = await f.withSession(async client =>
    (await client.query("SELECT pedpsy.statblank_bank_search($1,$2,$3) data", ["несуществующий-термин", null, 50])).rows[0].data, session);
  assert.deepEqual(empty, [], "no hits return an empty list");
  const audit = Number((await f.admin.query("SELECT count(*) n FROM pedpsy.access_audit_events WHERE reason='STATBLANK_BANK_METADATA'")).rows[0].n);
  assert.ok(audit >= 4, "every search is audited with the metadata reason");
}));

test("statblank bank: read returns the digest-pinned text; inputs are validated", setup(async (f, x) => {
  await seedBank(f);
  const session = researcherHash(x);
  const entry = await f.withSession(async client =>
    (await client.query("SELECT pedpsy.statblank_bank_read($1) data", ["test-anxiety-scale-20"])).rows[0].data, session);
  assert.equal(entry.title, entries[0].title);
  assert.equal(entry.content_sha256, createHash("sha256").update(contentFor("test-anxiety-scale-20"), "utf8").digest("hex"),
    "the stored digest matches the sha256 of the stored text");
  assert.ok(entry.content_md.startsWith("## Описание"));
  await assert.rejects(f.withSession(client => client.query("SELECT pedpsy.statblank_bank_read($1) data", ["Нет-Такого-Slug"]), session),
    e => e.code === "22023", "invalid slug shape is refused");
  await assert.rejects(f.withSession(client => client.query("SELECT pedpsy.statblank_bank_read($1) data", ["test-missing-slug"]), session),
    e => e.code === "P0002", "unknown slug is a neutral NOT_AVAILABLE");
  await assert.rejects(f.withSession(client => client.query("SELECT pedpsy.statblank_bank_search($1,$2,$3) data", ["", null, 0]), session),
    e => e.code === "22023", "limit below 1 is refused");
  await assert.rejects(f.withSession(client => client.query("SELECT pedpsy.statblank_bank_search($1,$2,$3) data", ["", null, 201]), session),
    e => e.code === "22023", "limit above 200 is refused");
}));
