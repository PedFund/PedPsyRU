#!/usr/bin/env node
"use strict";
// Stage 1 importer for the statblank reference bank (migration 161).
//
// Reads the local parse output (data/index.jsonl + data/raw/<slug>/content.md)
// and upserts the quarantine catalogue. Runs as the schema owner over the
// standard libpq environment (PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD/
// PGSSL); on the server: `set -a; . /etc/mettest/owner.env; set +a` before
// invoking. Idempotent: identical rows are skipped, changed rows are updated
// in place. `--dry-run` validates every entry against the SQL CHECK shapes
// without touching the database. The bank's own 12-entry "😊" category is a
// parsing artifact and is normalized to NULL here.
import {createHash} from "node:crypto";
import {readFileSync, existsSync} from "node:fs";
import path from "node:path";
import {Client} from "pg";

const SLUG = /^[a-z0-9][a-z0-9-]{1,119}$/;
const YEAR = /^(19|20)[0-9]{2}$/;
const KNOWN_CATEGORIES = new Set(["Интеллект и познание","Профориентация","Спорт и работоспособность","Стресс и копинг",
  "Личность и характер","Медицина и здоровье","Эмоции и состояния","Воля и саморегуляция","Общение и отношения",
  "Темперамент","Мотивация и ценности","Самооценка и Я-концепция"]);

function normalizeYear(value) {
  const match = String(value ?? "").match(/(19|20)[0-9]{2}/);
  return match ? match[0] : null;
}
function normalizeCount(value) {
  const text = String(value ?? "").trim();
  return /^[0-9]{1,4}$/.test(text) ? text : null;
}
function normalizeCategory(value) {
  const text = String(value ?? "").trim();
  return KNOWN_CATEGORIES.has(text) ? text : null;
}
function normalizeEntry(indexRow, contentMd, warnings) {
  const slug = String(indexRow.slug ?? "");
  if (!SLUG.test(slug)) throw new Error(`slug не подходит под шаблон: ${slug}`);
  const title = String(indexRow.title ?? "").trim();
  if (!(title.length >= 1 && title.length <= 300)) throw new Error(`title вне диапазона (1..300): ${slug}`);
  const category = normalizeCategory(indexRow.category);
  if (indexRow.category && !category) warnings.push(`категория "${indexRow.category}" -> NULL: ${slug}`);
  const authors = String(indexRow.authors ?? "").trim() || null;
  if (authors && authors.length > 300) throw new Error(`authors длиннее 300: ${slug}`);
  const year = normalizeYear(indexRow.year);
  const questions = normalizeCount(indexRow.questions);
  const scales = String(indexRow.scales ?? "").trim();
  if (scales && !/^[0-9]{1,3}$/.test(scales)) warnings.push(`scales "${scales}" -> NULL: ${slug}`);
  const sourceUrl = String(indexRow.url ?? "");
  if (!sourceUrl.startsWith("https://statblank.com/metodiki/") || sourceUrl.length > 300) {
    throw new Error(`source_url вне шаблона: ${slug}`);
  }
  if (!(contentMd.length >= 1000 && contentMd.length <= 4000000)) {
    throw new Error(`content_md вне диапазона (1000..4000000 символов): ${slug} (${contentMd.length})`);
  }
  return {
    slug, title, category, authors, year,
    questions: normalizeCount(indexRow.questions),
    scales: /^[0-9]{1,3}$/.test(scales) ? scales : null,
    source_url: sourceUrl,
    content_sha256: createHash("sha256").update(contentMd, "utf8").digest("hex"),
    content_md: contentMd,
    imported_at_ms: Date.now(),
  };
}

function parseArgs(argv) {
  const args = {data: null, dryRun: false};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--dry-run") args.dryRun = true;
    else if (argv[i] === "--data") args.data = argv[++i];
    else throw new Error(`неизвестный аргумент: ${argv[i]}`);
  }
  if (!args.data) throw new Error("укажите --data <каталог с index.jsonl и raw/>");
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  const indexPath = path.join(args.data, "index.jsonl");
  if (!existsSync(indexPath)) throw new Error(`нет ${indexPath}`);
  const rows = readFileSync(indexPath, "utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const warnings = [];
  const entries = rows.map(row => {
    const contentPath = path.join(args.data, "raw", row.slug, "content.md");
    if (!existsSync(contentPath)) throw new Error(`нет текста: ${contentPath}`);
    return normalizeEntry(row, readFileSync(contentPath, "utf8"), warnings);
  });
  const slugs = new Set(entries.map(e => e.slug));
  if (slugs.size !== entries.length) throw new Error("дубликаты slug в индексе");
  for (const warning of warnings.slice(0, 20)) console.error("WARN " + warning);
  console.log(`записей: ${entries.length}; предупреждений: ${warnings.length}`);
  if (args.dryRun) {console.log("DRY-RUN: база не менялась, все проверки пройдены"); return;}

  const ssl = String(process.env.PGSSL ?? "") === "require" ? {rejectUnauthorized: false} : undefined;
  const client = new Client({host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432),
    database: process.env.PGDATABASE, user: process.env.PGUSER, password: process.env.PGPASSWORD, ssl});
  await client.connect();
  let inserted = 0, updated = 0, unchanged = 0;
  try {
    await client.query("BEGIN");
    for (const entry of entries) {
      const result = await client.query(
        `INSERT INTO pedpsy.statblank_bank(slug,title,category,authors,year,questions,scales,source_url,content_sha256,content_md,imported_at_ms)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT(slug) DO UPDATE SET
           title=EXCLUDED.title,category=EXCLUDED.category,authors=EXCLUDED.authors,year=EXCLUDED.year,
           questions=EXCLUDED.questions,scales=EXCLUDED.scales,source_url=EXCLUDED.source_url,
           content_sha256=EXCLUDED.content_sha256,content_md=EXCLUDED.content_md,imported_at_ms=EXCLUDED.imported_at_ms
         WHERE pedpsy.statblank_bank.title IS DISTINCT FROM EXCLUDED.title
            OR pedpsy.statblank_bank.category IS DISTINCT FROM EXCLUDED.category
            OR pedpsy.statblank_bank.authors IS DISTINCT FROM EXCLUDED.authors
            OR pedpsy.statblank_bank.year IS DISTINCT FROM EXCLUDED.year
            OR pedpsy.statblank_bank.questions IS DISTINCT FROM EXCLUDED.questions
            OR pedpsy.statblank_bank.scales IS DISTINCT FROM EXCLUDED.scales
            OR pedpsy.statblank_bank.source_url IS DISTINCT FROM EXCLUDED.source_url
            OR pedpsy.statblank_bank.content_md IS DISTINCT FROM EXCLUDED.content_md
         RETURNING (xmax = 0) AS inserted`,
        [entry.slug, entry.title, entry.category, entry.authors, entry.year, entry.questions, entry.scales,
          entry.source_url, entry.content_sha256, entry.content_md, entry.imported_at_ms]);
      if (!result.rows.length) unchanged++;
      else if (result.rows[0].inserted) inserted++;
      else updated++;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
  console.log(`готово: вставлено ${inserted}, обновлено ${updated}, без изменений ${unchanged}`);
}

main().catch(error => {console.error("ИМПОРТ ПРЕРВАН: " + error.message); process.exitCode = 1;});
