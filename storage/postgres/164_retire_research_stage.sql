SET LOCAL search_path=pedpsy,pg_catalog;
-- 164: retire an ACTIVE stage that already carries data. Unlike the draft-only
-- close_research_stage ("delete", refuses STAGE_IN_USE), retire marks a live
-- stage closed in place: it stops appearing for participants and stops accepting
-- new enrollment, while every assignment, attempt, response and result stays
-- intact. Completed results remain readable through analytics and export.
CREATE FUNCTION retire_research_stage(study uuid,expected integer,target_stage uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
BEGIN
  -- Researcher-owner authority, study membership, study row lock and CAS on
  -- design_version; accepts an active study (never calls require_mutable_design).
  PERFORM pedpsy.lock_research_workbench(study,expected);
  IF (SELECT status FROM pedpsy.studies WHERE id=study)='closed' THEN RAISE EXCEPTION 'DESIGN_FROZEN' USING ERRCODE='P0001';END IF;
  IF target_stage IS NULL THEN RAISE EXCEPTION 'INVALID_STUDY_INPUT' USING ERRCODE='22023';END IF;
  PERFORM 1 FROM pedpsy.research_stages WHERE study_id=study AND id=target_stage AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_AVAILABLE' USING ERRCODE='P0002';END IF;
  UPDATE pedpsy.research_stages SET status='closed',updated_at=clock_timestamp() WHERE study_id=study AND id=target_stage;
  PERFORM pedpsy.finish_study_design(study,'studies.stages.retire');
  RETURN pedpsy.research_workbench_snapshot(study);
END $$;

-- The per-group access list must reflect the stage's real state: a retired
-- stage is "closed" for every group, regardless of its frozen opening row.
CREATE OR REPLACE FUNCTION group_stage_access_record(study uuid,target_group uuid,target_stage uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pedpsy,pg_temp AS $$
  SELECT jsonb_build_object('id',a.id,'study_id',t.study_id,'group_id',target_group,'stage_id',t.id,
    'status',CASE WHEN t.status='closed' THEN 'closed' WHEN a.id IS NULL THEN 'not_open' ELSE 'open' END,
    'revision',coalesce(a.revision,0),'opened_at',a.opened_at_ms)
  FROM pedpsy.research_stages t LEFT JOIN pedpsy.group_stage_access a ON a.study_id=t.study_id AND a.stage_id=t.id AND a.group_id=target_group
  WHERE t.study_id=study AND t.id=target_stage
$$;

REVOKE ALL ON FUNCTION retire_research_stage(uuid,integer,uuid),group_stage_access_record(uuid,uuid,uuid) FROM PUBLIC;
