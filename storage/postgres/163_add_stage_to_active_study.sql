SET LOCAL search_path=pedpsy,pg_catalog;
-- 163: permanent ability to ADD a next stage to an ACTIVE study, at any time.
-- Only additive: a new stage with the next ordinal and a copy of the chosen
-- source stage's assignments. Existing stages, their assignments, enrollments,
-- attempts, responses, results, participant passports and consents are never
-- touched. The new stage is NOT opened to any group (opening stays a separate,
-- explicit manual action). Editing/removing existing stages, renaming, changing
-- method sets or the passport schema still require a mutable (draft) design via
-- require_mutable_design; this function deliberately does not call it.
CREATE FUNCTION add_research_stage(study uuid,expected integer,source_stage uuid DEFAULT NULL,stage_display_name text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
DECLARE source uuid;next_ordinal integer;stage_code text;target uuid;
BEGIN
  -- Researcher-owner authority, study membership, study row lock and CAS on
  -- design_version; unlike require_mutable_design it accepts an active study.
  PERFORM pedpsy.lock_research_workbench(study,expected);
  IF (SELECT status FROM pedpsy.studies WHERE id=study)='closed' THEN RAISE EXCEPTION 'DESIGN_FROZEN' USING ERRCODE='P0001';END IF;
  IF stage_display_name IS NOT NULL AND (length(stage_display_name)>200 OR stage_display_name ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'INVALID_STUDY_INPUT' USING ERRCODE='22023';END IF;
  IF source_stage IS NULL THEN
    SELECT id INTO source FROM pedpsy.research_stages WHERE study_id=study AND status='active' ORDER BY ordinal DESC,id DESC LIMIT 1;
  ELSE
    SELECT id INTO source FROM pedpsy.research_stages WHERE study_id=study AND id=source_stage AND status='active';
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_AVAILABLE' USING ERRCODE='P0002';END IF;
  END IF;
  SELECT coalesce(max(ordinal),-1)+1 INTO next_ordinal FROM pedpsy.research_stages WHERE study_id=study;
  IF next_ordinal>=50 THEN RAISE EXCEPTION 'DESIGN_LIMIT' USING ERRCODE='54000';END IF;
  IF (SELECT count(*) FROM pedpsy.research_stages WHERE study_id=study)>=50 THEN RAISE EXCEPTION 'DESIGN_LIMIT' USING ERRCODE='54000';END IF;
  stage_code:='T'||next_ordinal;
  IF length(stage_code)>40 THEN RAISE EXCEPTION 'INVALID_STUDY_INPUT' USING ERRCODE='22023';END IF;
  IF EXISTS(SELECT 1 FROM pedpsy.research_stages WHERE study_id=study AND (lower(trim(code))=lower(trim(stage_code)) OR ordinal=next_ordinal)) THEN RAISE EXCEPTION 'DESIGN_DUPLICATE' USING ERRCODE='P0001';END IF;
  IF source IS NOT NULL AND EXISTS(SELECT 1 FROM pedpsy.assignments WHERE study_id=study AND stage_id=source AND status='active' AND NOT pedpsy.constructor_release_allowed(release_id)) THEN RAISE EXCEPTION 'NOT_AVAILABLE' USING ERRCODE='P0002';END IF;
  target:=gen_random_uuid();
  INSERT INTO pedpsy.research_stages(id,study_id,code,ordinal,based_on_stage_id) VALUES(target,study,stage_code,next_ordinal,source);
  IF source IS NOT NULL THEN
    -- Copy the same methods from the chosen source stage. New assignment rows get
    -- their own stage_id; the source stage's rows are left untouched.
    INSERT INTO pedpsy.assignments(id,study_id,group_id,stage_id,release_id)
      SELECT gen_random_uuid(),study,a.group_id,target,a.release_id FROM pedpsy.assignments a
        JOIN pedpsy.research_groups g ON g.id=a.group_id AND g.study_id=a.study_id AND g.status='active'
        WHERE a.study_id=study AND a.stage_id=source AND a.status='active';
  END IF;
  IF stage_display_name IS NOT NULL THEN
    UPDATE pedpsy.research_stages SET display_name=nullif(trim(stage_display_name),''),updated_at=clock_timestamp()
      WHERE study_id=study AND id=target;
  END IF;
  PERFORM pedpsy.finish_study_design(study,'studies.stages.add');
  RETURN pedpsy.research_workbench_snapshot(study);
END $$;
REVOKE ALL ON FUNCTION add_research_stage(uuid,integer,uuid,text) FROM PUBLIC;
