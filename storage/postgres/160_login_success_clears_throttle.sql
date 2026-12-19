SET LOCAL search_path=pedpsy,pg_catalog;
-- 160: a successful login and a consumed password reset clear the *personal*
-- admission buckets of that identity. Until now every attempt — including a
-- successful one — spent the per-code/per-email 5-per-15-minutes bucket and
-- nothing ever reset it, so a participant who signed in and out several times
-- was refused for the rest of the window (the reported "repeat sign-in blocked
-- for about 10 minutes"), and the first login with a freshly reset password
-- could still be throttled by the very attempts that made the user request the
-- reset. The shared global bucket and the escalation of *failed* attempts are
-- untouched: a success only ever clears its own identity.
CREATE OR REPLACE FUNCTION finish_participant_login(credential uuid,expected_version integer,derived_hash text,session_hash text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE c record; at bigint:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
BEGIN
  IF session_hash IS NULL OR session_hash !~ '^sha256:[a-f0-9]{64}$' THEN RAISE EXCEPTION 'INVALID_SESSION'; END IF;
  SELECT * INTO c FROM pedpsy.participant_credentials WHERE id=credential FOR UPDATE;
  IF FOUND THEN
    PERFORM 1 FROM pedpsy.studies WHERE id=c.study_id FOR SHARE;
    PERFORM 1 FROM pedpsy.participants WHERE study_id=c.study_id AND id=c.participant_id FOR SHARE;
  END IF;
  IF c.id IS NULL OR c.status<>'active' OR c.version IS DISTINCT FROM expected_version OR c.password_hash IS DISTINCT FROM derived_hash OR NOT EXISTS
    (SELECT 1 FROM pedpsy.studies s JOIN pedpsy.participants p ON p.study_id=s.id WHERE s.id=c.study_id AND p.id=c.participant_id AND s.status='active' AND s.dataset_kind='demo' AND p.status='active') THEN
    INSERT INTO pedpsy.access_audit_events(id,at_ms,action,outcome,reason) VALUES(gen_random_uuid(),at,'participant_login','deny','INVALID_LOGIN'); RETURN NULL;
  END IF;
  -- The verified login proves this identity, so its personal admission buckets
  -- are spent; only the shared global bucket keeps counting. Failed attempts
  -- are never cleared here.
  DELETE FROM pedpsy.login_throttles WHERE bucket_hash IN
    (SELECT 'sha256:'||encode(sha256(convert_to(k,'UTF8')),'hex') FROM
      (SELECT 'pedpsy-login:'||c.login_id
       UNION ALL SELECT 'pedpsy-email-login:'||c.study_id::text||':'||q.email_key FROM pedpsy.participant_contacts q
       WHERE q.study_id=c.study_id AND q.participant_id=c.participant_id AND q.status='active') keys(k));
  DELETE FROM pedpsy.login_locks WHERE bucket_hash IN
    (SELECT pedpsy.login_lock_key(i.scope,i.identity) FROM
      (SELECT 'participant-code' scope,c.login_id identity
       UNION ALL SELECT 'participant-email',q.email_key FROM pedpsy.participant_contacts q
       WHERE q.study_id=c.study_id AND q.participant_id=c.participant_id AND q.status='active') i(scope,identity));
  UPDATE pedpsy.participant_sessions SET revoked_at_ms=at WHERE credential_id=c.id AND revoked_at_ms IS NULL;
  INSERT INTO pedpsy.participant_sessions(token_hash,credential_id,study_id,participant_id,credential_version,created_at_ms,last_seen_at_ms,expires_at_ms)
    VALUES(session_hash,c.id,c.study_id,c.participant_id,c.version,at,at,at+1800000);
  INSERT INTO pedpsy.access_audit_events(id,at_ms,credential_id,study_id,action,outcome,reason)
    VALUES(gen_random_uuid(),at,c.id,c.study_id,'participant_login','allow','OWN_SCOPE');
  RETURN at+1800000;
END $$;
CREATE OR REPLACE FUNCTION pedpsy.consume_password_reset_v3(invite_digest text, email text, code_hash text, new_scheme text, new_salt text, new_hash text)
 RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE x record;target record;at bigint;normalized text;invite_study uuid;address_study uuid;candidate uuid;
BEGIN
  IF email IS NULL OR length(email) NOT BETWEEN 3 AND 320 OR code_hash !~ '^sha256:[a-f0-9]{64}$'
    OR new_scheme IS NULL OR new_salt IS NULL OR new_hash IS NULL THEN RETURN 'none';END IF;
  normalized:=lower(btrim(email));
  IF invite_digest IS NOT NULL AND invite_digest ~ '^sha256:[a-f0-9]{64}$' THEN
    BEGIN
      SELECT * INTO x FROM pedpsy.lock_registration_invite(invite_digest);
      invite_study:=x.study_id;
    EXCEPTION WHEN SQLSTATE 'P0002' THEN
      invite_study:=NULL;
    END;
  END IF;
  BEGIN
    address_study:=pedpsy.participant_login_study(normalized);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    address_study:=NULL;
  END;
  at:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  FOR candidate IN SELECT s FROM (VALUES (invite_study),(address_study)) v(s) WHERE s IS NOT NULL LOOP
    SELECT r.* INTO target FROM pedpsy.password_resets r
      JOIN pedpsy.participant_contacts c ON (c.study_id,c.participant_id)=(r.study_id,r.participant_id)
      WHERE r.study_id=candidate AND c.email_key=normalized AND c.status='active'
        AND r.status='pending' AND r.expires_at_ms>at
      ORDER BY r.created_at_ms DESC LIMIT 1 FOR UPDATE;
    CONTINUE WHEN target.id IS NULL;
    IF target.code_hash<>code_hash THEN
      IF target.attempts_remaining<=1 THEN
        UPDATE pedpsy.password_resets SET status='cancelled' WHERE id=target.id;
      ELSE
        UPDATE pedpsy.password_resets SET attempts_remaining=attempts_remaining-1 WHERE id=target.id;
      END IF;
      RETURN 'none';
    END IF;
    UPDATE pedpsy.participant_credentials SET scheme=new_scheme,salt=new_salt,password_hash=new_hash,version=version+1
      WHERE study_id=candidate AND participant_id=target.participant_id AND status='active';
    IF NOT FOUND THEN RETURN 'none';END IF;
    UPDATE pedpsy.password_resets SET status='used',used_at_ms=at WHERE id=target.id;
    -- Mailbox ownership is proven, so the fresh credential must not be refused
    -- by the throttle leftovers of the attempts that prompted the reset.
    DELETE FROM pedpsy.login_throttles WHERE bucket_hash IN
      (SELECT 'sha256:'||encode(sha256(convert_to(k,'UTF8')),'hex') FROM
        (SELECT 'pedpsy-email-login:'||candidate::text||':'||normalized
         UNION ALL SELECT 'pedpsy-login:'||cred.login_id FROM pedpsy.participant_credentials cred
         WHERE cred.study_id=candidate AND cred.participant_id=target.participant_id AND cred.status='active') keys(k));
    DELETE FROM pedpsy.login_locks WHERE bucket_hash IN
      (SELECT pedpsy.login_lock_key(i.scope,i.identity) FROM
        (SELECT 'participant-email' scope,normalized identity
         UNION ALL SELECT 'participant-code',cred.login_id FROM pedpsy.participant_credentials cred
         WHERE cred.study_id=candidate AND cred.participant_id=target.participant_id AND cred.status='active') i(scope,identity));
    RETURN 'ok';
  END LOOP;
  RETURN 'none';
END $$;
REVOKE ALL ON FUNCTION pedpsy.finish_participant_login(uuid,integer,text,text),pedpsy.consume_password_reset_v3(text,text,text,text,text,text) FROM PUBLIC;
