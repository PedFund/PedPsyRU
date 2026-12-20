SET LOCAL search_path=pedpsy,pg_catalog;
-- 162: the superadministrator realm may read the statblank reference bank.
-- Migration 161 allowed researcher/staff sessions only; the staff cabinet,
-- however, is usually driven by a superadministrator account, and the bank is
-- a read-only reference (never publishable or assignable), so the identity
-- guard now accepts all three staff-side roles. Participants stay outside:
-- the functions still require an authenticated staff-side actor with an
-- unexpired session.
CREATE OR REPLACE FUNCTION statblank_bank_search(in_query text,in_category text,in_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE a record;data jsonb;q text;
BEGIN
  SELECT * INTO a FROM pedpsy.account_actor();
  IF a.actor_role IS DISTINCT FROM 'researcher' AND a.actor_role IS DISTINCT FROM 'staff' AND a.actor_role IS DISTINCT FROM 'superadministrator' THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501'; END IF;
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
CREATE OR REPLACE FUNCTION statblank_bank_read(target_slug text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE a record;row statblank_bank%ROWTYPE;
BEGIN
  SELECT * INTO a FROM pedpsy.account_actor();
  IF a.actor_role IS DISTINCT FROM 'researcher' AND a.actor_role IS DISTINCT FROM 'staff' AND a.actor_role IS DISTINCT FROM 'superadministrator' THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF a.expires_at_ms<=floor(extract(epoch FROM clock_timestamp())*1000)::bigint THEN RAISE EXCEPTION 'AUTH_REQUIRED' USING ERRCODE='28000'; END IF;
  IF target_slug IS NULL OR target_slug !~ '^[a-z0-9][a-z0-9-]{1,119}$' THEN RAISE EXCEPTION 'INVALID_BANK_QUERY' USING ERRCODE='22023'; END IF;
  SELECT * INTO row FROM pedpsy.statblank_bank WHERE slug=target_slug;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_AVAILABLE' USING ERRCODE='P0002'; END IF;
  PERFORM pedpsy.record_account_check('account.read',true,'STATBLANK_BANK_TEXT');
  RETURN jsonb_build_object('slug',row.slug,'title',row.title,'category',row.category,'authors',row.authors,'year',row.year,
    'questions',row.questions,'scales',row.scales,'source_url',row.source_url,'content_sha256',row.content_sha256,'content_md',row.content_md);
END $$;
REVOKE ALL ON FUNCTION statblank_bank_search(text,text,integer),statblank_bank_read(text) FROM PUBLIC;
