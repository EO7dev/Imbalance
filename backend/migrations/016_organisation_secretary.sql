-- Additive, consent-bound secretary slot and employer-memory grants.
SET LOCAL search_path=pg_catalog,imbalance;
ALTER TABLE imbalance.employments ADD COLUMN employment_kind text NOT NULL DEFAULT 'employee' CHECK(employment_kind IN('employee','secretary'));
-- Create the replacement invariant before dropping the stricter old one.
CREATE UNIQUE INDEX one_live_employment_per_org_kind ON imbalance.employments(organization_id,employment_kind) WHERE status IN('active','suspended');
DROP INDEX imbalance.one_live_employment_per_org;
CREATE FUNCTION imbalance.accept_invite_kind(p_invite uuid,p_org uuid,p_kind text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); r imbalance.hiring_invites%ROWTYPE; e imbalance.employments%ROWTYPE; eid uuid;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN('employee','secretary') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO r FROM imbalance.hiring_invites WHERE id=p_invite AND organization_id=p_org FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF r.status='accepted' THEN
  SELECT * INTO e FROM imbalance.employments WHERE invite_id=r.id AND organization_id=p_org;
  IF NOT FOUND OR e.employment_kind IS DISTINCT FROM p_kind THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN e.id;
 END IF;
 IF r.status<>'pending' OR r.consent_id IS NULL OR r.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.employments WHERE organization_id=p_org AND employment_kind=p_kind AND status IN('active','suspended')) THEN RAISE EXCEPTION 'PILOT_LIMIT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.employments(agent_id,organization_id,invite_id,agent_name,employment_kind) VALUES(r.agent_id,p_org,r.id,r.agent_name,p_kind) RETURNING id INTO eid;
 INSERT INTO imbalance.deployments(employment_id,organization_id) VALUES(eid,p_org);
 UPDATE imbalance.hiring_invites SET status='accepted' WHERE id=r.id;
 PERFORM imbalance.audit(a,p_org,NULL,CASE WHEN p_kind='secretary' THEN 'secretary.created' ELSE 'employment.created' END,eid);
 RETURN eid;
END $$;
CREATE OR REPLACE FUNCTION imbalance.accept_invite(p_invite uuid,p_org uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
 SELECT imbalance.accept_invite_kind(p_invite,p_org,'employee')
$$;
CREATE FUNCTION imbalance.accept_secretary_invite(p_invite uuid,p_org uuid) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
 SELECT imbalance.accept_invite_kind(p_invite,p_org,'secretary')
$$;
-- Immutable grant revisions are attached to exactly these employment revisions.
CREATE TABLE imbalance.m05_secretary_grants(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,secretary_id uuid NOT NULL,source_employment_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision BETWEEN 1 AND 2147483646),secretary_revision integer NOT NULL CHECK(secretary_revision>0),
 source_revision integer NOT NULL CHECK(source_revision>0),enabled boolean NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(secretary_id<>source_employment_id),
 FOREIGN KEY(secretary_id,organization_id) REFERENCES imbalance.employments(id,organization_id),
 FOREIGN KEY(source_employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id),
 UNIQUE(secretary_id,source_employment_id,revision)
);
ALTER TABLE imbalance.m05_secretary_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.m05_secretary_grants FROM PUBLIC,imbalance_app,imbalance_worker;
CREATE TRIGGER m05_secretary_grants_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_secretary_grants FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
ALTER TABLE imbalance.m05_retrievals ADD COLUMN secretary_grant_ids uuid[] NOT NULL DEFAULT '{}' CHECK(cardinality(secretary_grant_ids)<=128);
CREATE FUNCTION imbalance.m05_secretary_grant_live(o uuid,s uuid,src uuid) RETURNS uuid LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT g.id FROM imbalance.m05_secretary_grants g
 JOIN imbalance.employments secretary ON secretary.id=g.secretary_id AND secretary.organization_id=o
 JOIN imbalance.employments employee ON employee.id=g.source_employment_id AND employee.organization_id=o
 WHERE g.organization_id=o AND g.secretary_id=s AND g.source_employment_id=src
 AND secretary.employment_kind='secretary' AND employee.employment_kind='employee'
 AND secretary.status='active' AND employee.status='active'
 AND g.secretary_revision=secretary.revision AND g.source_revision=employee.revision
 AND g.enabled AND NOT EXISTS(SELECT 1 FROM imbalance.m05_secretary_grants n WHERE n.secretary_id=s AND n.source_employment_id=src AND n.revision>g.revision)
$$;
CREATE FUNCTION imbalance.m05_secretary_grant_json(g imbalance.m05_secretary_grants) RETURNS jsonb LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',g.id,'secretaryId',g.secretary_id,'sourceEmploymentId',g.source_employment_id,'sourceEmployeeName',e.agent_name,
 'revision',g.revision,'secretaryRevision',g.secretary_revision,'sourceRevision',g.source_revision,'enabled',g.enabled,
 'current',coalesce(imbalance.m05_secretary_grant_live(g.organization_id,g.secretary_id,g.source_employment_id)=g.id,false))
 FROM imbalance.employments e WHERE e.id=g.source_employment_id AND e.organization_id=g.organization_id
$$;
CREATE FUNCTION imbalance.m07_secretary(o uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE emp imbalance.employments%ROWTYPE; grants jsonb;
BEGIN
 PERFORM imbalance.require_owner(o);
 SELECT * INTO emp FROM imbalance.employments WHERE organization_id=o AND employment_kind='secretary' AND status IN('active','suspended');
 IF NOT FOUND THEN RETURN jsonb_build_object('organizationId',o,'secretary',NULL,'grants','[]'::jsonb); END IF;
 SELECT coalesce(jsonb_agg(imbalance.m05_secretary_grant_json(g) ORDER BY g.source_employment_id),'[]'::jsonb) INTO grants
 FROM (SELECT DISTINCT ON(source_employment_id) * FROM imbalance.m05_secretary_grants WHERE secretary_id=emp.id AND organization_id=o ORDER BY source_employment_id,revision DESC LIMIT 128) g;
 RETURN jsonb_build_object('organizationId',o,'secretary',jsonb_build_object('id',emp.id,'agentName',emp.agent_name,'status',emp.status,'revision',emp.revision),'grants',grants);
END $$;
CREATE FUNCTION imbalance.m05_secretary_grant(o uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); secretary imbalance.employments%ROWTYPE; source imbalance.employments%ROWTYPE; previous imbalance.m05_secretary_grants%ROWTYPE; g imbalance.m05_secretary_grants%ROWTYPE; prior jsonb; op text;
BEGIN
 IF NOT imbalance.m05_exact(b,ARRAY['secretaryId','sourceEmploymentId','secretaryRevision','sourceRevision','expectedRevision','enabled'])
 OR NOT imbalance.m06_uuid(b->'secretaryId') OR NOT imbalance.m06_uuid(b->'sourceEmploymentId') OR b->>'secretaryId'=b->>'sourceEmploymentId'
 OR NOT imbalance.m05_int(b->'secretaryRevision',1,2147483647) OR NOT imbalance.m05_int(b->'sourceRevision',1,2147483647)
 OR NOT imbalance.m05_int(b->'expectedRevision',0,2147483645) OR jsonb_typeof(b->'enabled') IS DISTINCT FROM 'boolean' THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 op:=CASE WHEN (b->>'enabled')::boolean THEN 'secretary.grant' ELSE 'secretary.revoke' END;
 prior:=imbalance.m05_prior('org',o,k,a,op,b);
 IF prior IS NOT NULL THEN RETURN prior; END IF;
 SELECT * INTO secretary FROM imbalance.employments WHERE id=(b->>'secretaryId')::uuid AND organization_id=o AND employment_kind='secretary';
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO source FROM imbalance.employments WHERE id=(b->>'sourceEmploymentId')::uuid AND organization_id=o AND employment_kind='employee';
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF secretary.revision IS DISTINCT FROM (b->>'secretaryRevision')::integer OR source.revision IS DISTINCT FROM (b->>'sourceRevision')::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO previous FROM imbalance.m05_secretary_grants WHERE secretary_id=secretary.id AND source_employment_id=source.id ORDER BY revision DESC LIMIT 1;
 IF coalesce(previous.revision,0) IS DISTINCT FROM (b->>'expectedRevision')::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF (b->>'enabled')::boolean THEN
  IF (b->>'expectedRevision')::integer>=2147483645 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF secretary.status<>'active' OR source.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
  IF previous.id IS NULL AND (SELECT count(DISTINCT source_employment_id) FROM imbalance.m05_secretary_grants WHERE secretary_id=secretary.id)>=128 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 ELSE
  IF previous.id IS NULL OR NOT previous.enabled THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 END IF;
 INSERT INTO imbalance.m05_secretary_grants(organization_id,secretary_id,source_employment_id,revision,secretary_revision,source_revision,enabled)
 VALUES(o,secretary.id,source.id,coalesce(previous.revision,0)+1,secretary.revision,source.revision,(b->>'enabled')::boolean) RETURNING * INTO g;
 PERFORM imbalance.audit(a,o,NULL,op,g.id);
 RETURN imbalance.m05_record('org',o,k,a,op,b,imbalance.m05_secretary_grant_json(g));
END $$;
-- The new UX uses an exact secretary route, not an arbitrary employee route.
CREATE FUNCTION imbalance.m07_secretary_chat(o uuid,e uuid,c uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM imbalance.require_owner(o);
 IF NOT EXISTS(SELECT 1 FROM imbalance.employments WHERE id=e AND organization_id=o AND employment_kind='secretary' AND status IN('active','suspended')) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN imbalance.m07_chat(o,e,c);
END $$;
CREATE FUNCTION imbalance.m07_secretary_send(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE emp imbalance.employments%ROWTYPE;
BEGIN
 emp:=imbalance.m07_lock(o,e);
 IF emp.employment_kind<>'secretary' OR emp.status<>'active' THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN imbalance.m07_send(o,e,k,b);
END $$;
-- Helpers stay inaccessible directly. Existing worker entrypoints are replaced
-- below, preserving their exact grants and original behavior for v1 callers.
REVOKE ALL ON FUNCTION imbalance.accept_invite_kind(uuid,uuid,text),imbalance.accept_secretary_invite(uuid,uuid),imbalance.m05_secretary_grant_live(uuid,uuid,uuid),imbalance.m05_secretary_grant_json(imbalance.m05_secretary_grants),imbalance.m07_secretary(uuid),imbalance.m05_secretary_grant(uuid,uuid,jsonb),imbalance.m07_secretary_chat(uuid,uuid,uuid),imbalance.m07_secretary_send(uuid,uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION imbalance.accept_secretary_invite(uuid,uuid),imbalance.m07_secretary(uuid),imbalance.m05_secretary_grant(uuid,uuid,jsonb),imbalance.m07_secretary_chat(uuid,uuid,uuid),imbalance.m07_secretary_send(uuid,uuid,uuid,jsonb) TO imbalance_app;

CREATE OR REPLACE FUNCTION imbalance.m05_receipt_current(r imbalance.m03_runs,x imbalance.m05_retrievals) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(x.run_id=r.id AND NOT EXISTS(
 SELECT 1 FROM unnest(x.memory_ids) i LEFT JOIN imbalance.m05_memory m ON m.id=i AND m.organization_id=r.organization_id 
 WHERE m.id IS NULL OR NOT imbalance.m05_memory_current(m) OR (m.employment_id IS NOT NULL AND m.employment_id<>r.employment_id AND NOT coalesce(imbalance.m05_secretary_grant_live(r.organization_id,r.employment_id,m.employment_id)=ANY(x.secretary_grant_ids),false)))
 AND NOT EXISTS(SELECT 1 FROM unnest(x.secretary_grant_ids) i LEFT JOIN imbalance.m05_secretary_grants g ON g.id=i AND g.organization_id=r.organization_id AND g.secretary_id=r.employment_id WHERE g.id IS NULL OR imbalance.m05_secretary_grant_live(r.organization_id,r.employment_id,g.source_employment_id) IS DISTINCT FROM g.id)
 AND NOT EXISTS(
 SELECT 1 FROM unnest(x.lesson_ids) i LEFT JOIN imbalance.m05_run_pins p ON p.run_id=r.id AND i=ANY(p.lesson_ids)
 LEFT JOIN imbalance.m05_lessons l ON l.id=i AND l.organization_id=r.organization_id AND l.employment_id=r.employment_id
 WHERE p.run_id IS NULL OR l.id IS NULL OR NOT imbalance.m05_lesson_current(l))
 AND NOT EXISTS(
 SELECT 1 FROM unnest(x.transfer_ids) i LEFT JOIN imbalance.m05_run_pins p ON p.run_id=r.id
 LEFT JOIN imbalance.m05_snapshots s ON s.id=p.snapshot_id AND i=ANY(s.transfer_ids)
 LEFT JOIN imbalance.m03_execution_pins ep ON ep.id=r.pin_id AND ep.agent_id=s.agent_id
 LEFT JOIN imbalance.m05_transfers t ON t.id=i AND t.agent_id=s.agent_id
 WHERE ep.id IS NULL OR t.id IS NULL OR NOT imbalance.m05_transfer_current(t)),false)
$$;

CREATE OR REPLACE FUNCTION imbalance.m05_retrieval_candidates(rid uuid,f uuid,i integer,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; x imbalance.m05_retrievals%ROWTYPE; pin imbalance.m05_run_pins%ROWTYPE;
 cap integer; budget integer; result jsonb; cnt integer; total bigint; memory_ids uuid[]; lesson_ids uuid[]; transfer_ids uuid[]; truncated boolean; secretary_ids uuid[]; include_secretary boolean;
BEGIN
 r:=imbalance.m03_locked_run(rid,f,true);
 IF NOT r.provision_started OR r.sandbox_id IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF i IS NULL OR i NOT BETWEEN 1 AND 512 OR NOT (imbalance.m05_exact(b,ARRAY['query','tags','context','byteBudget','limit']) OR (imbalance.m05_exact(b,ARRAY['query','tags','context','byteBudget','limit','includeSecretaryMemory']) AND b->'includeSecretaryMemory'='true'::jsonb))
 OR NOT imbalance.m05_text(b->'query',512) OR NOT imbalance.m05_tags(b->'tags') OR NOT imbalance.m05_context(b->'context')
 OR NOT imbalance.m05_int(b->'byteBudget',256,8192) OR NOT imbalance.m05_int(b->'limit',1,16) THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 budget:=(b->>'byteBudget')::numeric::integer; cap:=least(16384,(r.reserved->>'maxTokens')::integer/2);
 PERFORM imbalance.m05_lock();
 r:=imbalance.m03_locked_run(rid,f,true);
 include_secretary:=coalesce(b->'includeSecretaryMemory'='true'::jsonb,false);
 IF include_secretary AND NOT EXISTS(SELECT 1 FROM imbalance.employments WHERE id=r.employment_id AND organization_id=r.organization_id AND status='active' AND employment_kind='secretary') THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 SELECT * INTO pin FROM imbalance.m05_run_pins WHERE run_id=rid;
 SELECT * INTO x FROM imbalance.m05_retrievals WHERE run_id=rid AND ordinal=i;
 IF FOUND THEN
  IF x.request IS DISTINCT FROM b THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  IF NOT imbalance.m05_receipt_current(r,x) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM imbalance.m05_lessons WHERE source_run_id=rid AND ordinal=i) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  SELECT count(*),coalesce(sum(reserved_bytes),0) INTO cnt,total FROM imbalance.m05_retrievals WHERE run_id=rid;
  IF cnt>=4 OR total+budget>cap THEN RAISE EXCEPTION 'BUDGET_EXHAUSTED' USING ERRCODE='P0001'; END IF;
  -- Scope and applicability first. Coarse lexical/tag relevance selects a
  -- bounded candidate window; the trusted host ranks within it locally.
  WITH eligible AS (
   SELECT m.id,'memory' AS typ,imbalance.m05_memory_item(m) AS item
   FROM (SELECT DISTINCT ON(employment_id,key) * FROM imbalance.m05_memory
    WHERE organization_id=r.organization_id AND (employment_id IS NULL OR employment_id=r.employment_id OR (include_secretary AND imbalance.m05_secretary_grant_live(r.organization_id,r.employment_id,employment_id) IS NOT NULL))
    ORDER BY employment_id,key,revision DESC) m WHERE imbalance.m05_memory_current(m)
   UNION ALL
   SELECT l.id,'lesson',imbalance.m05_lesson_item(l) FROM imbalance.m05_lessons l
   WHERE l.id=ANY(pin.lesson_ids) AND l.organization_id=r.organization_id AND l.employment_id=r.employment_id AND imbalance.m05_lesson_current(l)
   AND (b->'tags'||jsonb_build_array(b->>'context')) @> (l.content->'applicability')
   UNION ALL
   SELECT t.id,'transfer',imbalance.m05_transfer_item(t) FROM imbalance.m05_snapshots s JOIN imbalance.m03_execution_pins ep ON ep.id=r.pin_id AND ep.agent_id=s.agent_id
   JOIN imbalance.m05_transfers t ON t.id=ANY(s.transfer_ids) AND t.agent_id=s.agent_id
   WHERE s.id=pin.snapshot_id AND imbalance.m05_transfer_current(t) AND t.content->>'context' IN('general',b->>'context')
  ), scored AS (
   SELECT *,CASE WHEN item->'tags' ?| ARRAY(SELECT jsonb_array_elements_text(b->'tags')) THEN 0 ELSE 1 END AS tag_rank,
    CASE WHEN strpos(lower(item->>'text'),lower(b->>'query'))>0 THEN 0 ELSE 1 END AS phrase_rank,
    CASE WHEN item->>'kind'='commitment' THEN 0 ELSE 1 END AS commitment_rank FROM eligible
  ), lanes AS (
   SELECT *,row_number() OVER(PARTITION BY typ ORDER BY tag_rank,phrase_rank,commitment_rank,id) AS lane_pos FROM scored
  ), ranked AS (
   -- All applicable portable records (snapshot cap 64), plus at most 64
   -- applicable local lessons, get a protected candidate lane. This leaves
   -- at least 128 slots for memory and other scored candidates. The host
   -- still ranks relevance, applicability and commitments, and enforces the
   -- original result and byte budgets. No privilege or token grant changes.
   SELECT *,row_number() OVER(ORDER BY CASE WHEN typ='transfer' OR (typ='lesson' AND lane_pos<=64) THEN 0 ELSE 1 END,
    tag_rank,phrase_rank,commitment_rank,typ,id) AS pos FROM lanes ORDER BY pos LIMIT 257
  )
  SELECT coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='memory' AND pos<=256),'{}'::uuid[]),
   coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='lesson' AND pos<=256),'{}'::uuid[]),
   coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='transfer' AND pos<=256),'{}'::uuid[]),count(*)>256
  INTO memory_ids,lesson_ids,transfer_ids,truncated FROM ranked;
  SELECT coalesce(array_agg(DISTINCT g),'{}'::uuid[]) INTO secretary_ids FROM (
   SELECT imbalance.m05_secretary_grant_live(r.organization_id,r.employment_id,m.employment_id) g FROM imbalance.m05_memory m
   WHERE m.id=ANY(memory_ids) AND m.employment_id IS NOT NULL AND m.employment_id<>r.employment_id
  ) grants WHERE g IS NOT NULL;
  PERFORM imbalance.m03_charge_storage(r,octet_length(b::text)+64+16*(cardinality(memory_ids)+cardinality(lesson_ids)+cardinality(transfer_ids)+cardinality(secretary_ids)));
  INSERT INTO imbalance.m05_retrievals(run_id,ordinal,request,reserved_bytes,memory_ids,lesson_ids,transfer_ids,truncated,secretary_grant_ids) VALUES(rid,i,b,budget,memory_ids,lesson_ids,transfer_ids,truncated,secretary_ids) RETURNING * INTO x;
 END IF;
 SELECT coalesce(jsonb_agg(item ORDER BY id),'[]'::jsonb) INTO result FROM (
 SELECT m.id,imbalance.m05_memory_item(m)||CASE WHEN m.employment_id IS NOT NULL AND m.employment_id<>r.employment_id
 THEN jsonb_build_object('sourceEmployment',jsonb_build_object('id',e.id,'agentName',e.agent_name)) ELSE '{}'::jsonb END item
 FROM imbalance.m05_memory m LEFT JOIN imbalance.employments e ON e.id=m.employment_id AND e.organization_id=m.organization_id WHERE m.id=ANY(x.memory_ids)
 UNION ALL SELECT l.id,imbalance.m05_lesson_item(l) FROM imbalance.m05_lessons l WHERE l.id=ANY(x.lesson_ids)
 UNION ALL SELECT t.id,imbalance.m05_transfer_item(t) FROM imbalance.m05_transfers t WHERE t.id=ANY(x.transfer_ids)
 ) q;
 IF NOT imbalance.m05_receipt_current(r,x) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_locked_run(rid,f,true);
 RETURN jsonb_build_object('snapshotId',pin.snapshot_id,'items',result,'truncated',x.truncated);
END $$;
