SET LOCAL search_path=pedpsy,pg_catalog;
-- 159: the participant can read their own display code (шифр) for the session
-- menu. The code already exists on pedpsy.participants; the runtime role has no
-- direct SELECT there, so the read stays behind one SECURITY DEFINER function
-- scoped to the current session actor. No existing function or relation changes.

CREATE OR REPLACE FUNCTION pedpsy.read_own_display_code()
 RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE actor record;
BEGIN
  SELECT * INTO actor FROM pedpsy.session_actor() WHERE actor_role='participant';
  IF actor.participant_id IS NULL THEN RETURN NULL;END IF;
  RETURN (SELECT p.display_code FROM pedpsy.participants p
    WHERE p.study_id=actor.study_id AND p.id=actor.participant_id AND p.status='active');
END $$;

REVOKE ALL ON FUNCTION pedpsy.read_own_display_code() FROM PUBLIC;
