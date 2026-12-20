SET LOCAL search_path=pedpsy,pg_catalog;
-- 161: statblank reference bank, stage 1 of the archive plan: 3,479 parsed
-- method descriptions (title/authors/category/year/question and scale counts
-- plus the full source text pinned by a sha256 digest) stored as a quarantine
-- catalogue. Nothing here is publishable or assignable, and nothing is exposed
-- to participants; promoting an entry into the real method pipeline stays a
-- separate explicit decision per method. The table is default-deny (RLS, no
-- grants); reads go through SECURITY DEFINER functions behind the existing
-- researcher/staff identity guard with the standard metadata audit; writes
-- happen only through scripts/import-statblank-bank.mjs running as the schema
-- owner. Field formats were verified against the full 3,479-entry index
-- before the CHECKs were written.
CREATE TABLE statblank_bank(
  slug text PRIMARY KEY CHECK(slug ~ '^[a-z0-9][a-z0-9-]{1,119}$'),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 300),
  category text CHECK(category IS NULL OR length(category) BETWEEN 1 AND 120),
  authors text CHECK(authors IS NULL OR length(authors) <= 300),
  year text CHECK(year IS NULL OR year ~ '^(19|20)[0-9]{2}$'),
  questions text CHECK(questions IS NULL OR questions ~ '^[0-9]{1,4}$'),
  scales text CHECK(scales IS NULL OR scales ~ '^[0-9]{1,3}$'),
  source_url text NOT NULL CHECK(source_url ~ '^https://statblank[.]com/metodiki/' AND length(source_url) <= 300),
  content_sha256 text NOT NULL CHECK(content_sha256 ~ '^[a-f0-9]{64}$'),
  content_md text NOT NULL CHECK(length(content_md) BETWEEN 1000 AND 4000000),
  imported_at_ms bigint NOT NULL CHECK(imported_at_ms BETWEEN 1577836800000 AND 4102444800000),
  search_vector tsvector GENERATED ALWAYS AS (to_tsvector('russian',coalesce(title,'')||' '||coalesce(authors,'')||' '||coalesce(category,''))) STORED
);
CREATE INDEX statblank_bank_search ON statblank_bank USING gin(search_vector);
CREATE INDEX statblank_bank_category ON statblank_bank(category);
ALTER TABLE statblank_bank ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON statblank_bank FROM PUBLIC;
CREATE FUNCTION statblank_bank_search(in_query text,in_category text,in_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE a record;data jsonb;q text;
BEGIN
  SELECT * INTO a FROM pedpsy.account_actor();
  IF a.actor_role IS DISTINCT FROM 'researcher' AND a.actor_role IS DISTINCT FROM 'staff' THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF a.expires_at_ms<=floor(extract(epoch FROM clock_timestamp())*1000)::bigint THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='28000'; END IF;
  IF in_limit IS NULL OR in_limit NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_BANK_QUERY' USING ERRCODE='22023'; END IF;
  IF in_category IS NOT NULL AND (length(in_category)<1 OR length(in_category)>120) THEN RAISE EXCEPTION 'INVALID_BANK_QUERY' USING ERRCODE='22023'; END IF;
  q:=btrim(coalesce(in_query,''));
  IF length(q)>200 THEN RAISE EXCEPTION 'INVALID_BANK_QUERY' USING ERRCODE='22023'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'slug',b.slug,'title',b.title,'category',b.category,'authors',b.authors,'year',b.year,
      'questions',b.questions,'scales',b.scales,'source_url',b.source_url) ORDER BY b.title,b.slug),'[]'::jsonb)
    INTO data
  FROM (
    SELECT * FROM pedpsy.statblank_bank b
    WHERE (in_category IS NULL OR b.category=in_category)
      AND (q='' OR b.search_vector @@ plainto_tsquery('russian',q) OR b.title ILIKE '%'||q||'%' OR coalesce(b.authors,'') ILIKE '%'||q||'%')
    ORDER BY b.title,b.slug LIMIT in_limit
  ) b;
  IF jsonb_array_length(data)>200 OR octet_length(data::text)>1048576 THEN RAISE EXCEPTION 'EXPORT_LIMIT' USING ERRCODE='54000'; END IF;
  PERFORM pedpsy.record_account_check('account.read',true,'STATBLANK_BANK_METADATA');
  RETURN data;
END $$;
CREATE FUNCTION statblank_bank_read(target_slug text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE a record;row statblank_bank%ROWTYPE;
BEGIN
  SELECT * INTO a FROM pedpsy.account_actor();
  IF a.actor_role IS DISTINCT FROM 'researcher' AND a.actor_role IS DISTINCT FROM 'staff' THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF a.expires_at_ms<=floor(extract(epoch FROM clock_timestamp())*1000)::bigint THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='28000'; END IF;
  IF target_slug IS NULL OR target_slug !~ '^[a-z0-9][a-z0-9-]{1,119}$' THEN RAISE EXCEPTION 'INVALID_BANK_QUERY' USING ERRCODE='22023'; END IF;
  SELECT * INTO row FROM pedpsy.statblank_bank WHERE slug=target_slug;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_AVAILABLE' USING ERRCODE='P0002'; END IF;
  PERFORM pedpsy.record_account_check('account.read',true,'STATBLANK_BANK_TEXT');
  RETURN jsonb_build_object('slug',row.slug,'title',row.title,'category',row.category,'authors',row.authors,'year',row.year,
    'questions',row.questions,'scales',row.scales,'source_url',row.source_url,'content_sha256',row.content_sha256,'content_md',row.content_md);
END $$;
REVOKE ALL ON FUNCTION statblank_bank_search(text,text,integer),statblank_bank_read(text) FROM PUBLIC;
