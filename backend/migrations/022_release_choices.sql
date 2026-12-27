-- Select an exact certificate only AFTER the M02 deployment and M03 execution
-- approvals. Rollback also requires a fresh pin. No grant is copied forward.
CREATE TABLE imbalance.p05_choices(
 pin_id uuid PRIMARY KEY REFERENCES imbalance.m03_execution_pins(id),certificate_id uuid NOT NULL REFERENCES imbalance.m06_certificates(id),
 organization_id uuid NOT NULL, employment_id uuid NOT NULL, request_id uuid NOT NULL, intent jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(organization_id,request_id),
 FOREIGN KEY(pin_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id)
);
ALTER TABLE imbalance.p05_choices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.p05_choices FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON imbalance.p05_choices FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE OR REPLACE FUNCTION imbalance.p06_certified_pin(p_pin uuid) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE p imbalance.m03_execution_pins; a imbalance.p05_offers; l imbalance.m08_listing_revisions; k text;
BEGIN
 IF NOT coalesce(imbalance.p05_base_pin(p_pin),false) THEN RETURN false; END IF;
 SELECT * INTO STRICT p FROM imbalance.m03_execution_pins WHERE id=p_pin;
 SELECT x.* INTO a FROM imbalance.p05_offers x JOIN imbalance.employments e ON e.invite_id=x.invite_id WHERE e.id=p.employment_id;
 IF NOT FOUND THEN RETURN true; END IF;
 SELECT * INTO STRICT l FROM imbalance.m08_listing_revisions WHERE agent_id=a.agent_id AND revision=a.revision;
 FOREACH k IN ARRAY ARRAY['maxTokens','maxCostMicros','maxSeconds','maxToolCalls'] LOOP
  IF (p.budgets->>k)::bigint>(l.terms->'limits'->>k)::bigint THEN RETURN false; END IF;
 END LOOP;
 RETURN (l.terms->'capabilities') @> p.grants AND EXISTS(
 SELECT 1 FROM imbalance.m06_certificates c JOIN imbalance.m06_releases r ON r.agent_id=c.agent_id AND r.binding_digest=c.binding_digest
 LEFT JOIN imbalance.p05_choices choice ON choice.pin_id=p.id
 WHERE c.id=coalesce(choice.certificate_id,a.certificate_id) AND c.agent_id=p.agent_id AND c.expires_at>clock_timestamp()
 AND NOT EXISTS(SELECT 1 FROM imbalance.m06_certificate_revocations WHERE certificate_id=c.id)
 AND r.version_id=p.version_id AND r.artifact_id=p.artifact_id AND r.credential_revision=p.credential_revision AND r.snapshot_id IS NULL);
END $$;
CREATE OR REPLACE FUNCTION imbalance.m06_upgrade(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE emp imbalance.employments%ROWTYPE; p uuid; prior imbalance.p05_choices; target imbalance.m06_releases; cert imbalance.m06_certificates;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);
 IF k IS NULL OR NOT imbalance.m05_exact(b,ARRAY['candidate','certificateId','expectedPinId','expectedEmploymentRevision']) OR NOT imbalance.m06_candidate_valid(b->'candidate')
 OR NOT imbalance.m06_uuid(b->'certificateId') OR NOT imbalance.m06_uuid(b->'expectedPinId') OR NOT imbalance.m05_int(b->'expectedEmploymentRevision',1,2147483647) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=o FOR UPDATE;
 SELECT * INTO emp FROM imbalance.employments WHERE organization_id=o AND id=e FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF emp.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 SELECT pin_id INTO p FROM imbalance.m03_current_execution WHERE organization_id=o AND employment_id=e FOR SHARE;
 IF emp.revision IS DISTINCT FROM (b->>'expectedEmploymentRevision')::numeric::integer OR p IS DISTINCT FROM (b->>'expectedPinId')::uuid THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;

 SELECT * INTO prior FROM imbalance.p05_choices WHERE organization_id=o AND request_id=k;
 IF FOUND AND (prior.intent IS DISTINCT FROM b OR prior.employment_id<>e) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.p05_offers WHERE invite_id=emp.invite_id) OR
 EXISTS(SELECT 1 FROM imbalance.m03_runs WHERE employment_id=e AND state IN ('running','reconciliation_required'))
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 SELECT * INTO cert FROM imbalance.m06_certificates WHERE id=(b->>'certificateId')::uuid AND agent_id=emp.agent_id AND expires_at>clock_timestamp();
 IF NOT FOUND OR EXISTS(SELECT 1 FROM imbalance.m06_certificate_revocations WHERE certificate_id=cert.id)
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 SELECT r.* INTO target FROM imbalance.m06_releases r JOIN imbalance.m03_execution_pins x ON x.id=p AND x.agent_id=r.agent_id
 AND x.version_id=r.version_id AND x.artifact_id=r.artifact_id AND x.credential_revision=r.credential_revision
 WHERE r.agent_id=emp.agent_id AND r.binding_digest=cert.binding_digest AND r.snapshot_id IS NULL;
 IF NOT FOUND OR imbalance.m06_candidate_json(target) IS DISTINCT FROM b->'candidate' OR
 imbalance.m05_digest(imbalance.m06_binding(emp.agent_id,b->'candidate')) IS DISTINCT FROM target.binding_digest
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF prior.pin_id IS NULL THEN
  IF EXISTS(SELECT 1 FROM imbalance.p05_choices WHERE pin_id=p) THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
  INSERT INTO imbalance.p05_choices(pin_id,certificate_id,organization_id,employment_id,request_id,intent) VALUES(p,cert.id,o,e,k,b);
  PERFORM imbalance.audit(imbalance.actor_id(),o,NULL,'execution.certificate_approved',p);
 END IF;
 IF NOT coalesce(imbalance.m03_pin_current(p),false) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 RETURN jsonb_build_object('pinId',p,'certificateId',cert.id);
END $$;
CREATE FUNCTION imbalance.p04_fixture_exclusion() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM 1 FROM imbalance.m06_evaluations WHERE id=NEW.evaluation_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM imbalance.m06_certificates WHERE evaluation_id=NEW.evaluation_id) THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION imbalance.p04_fixture_exclusion() FROM PUBLIC;
CREATE TRIGGER p04_fixture_exclusion BEFORE INSERT ON imbalance.m06_fixture_reports FOR EACH ROW EXECUTE FUNCTION imbalance.p04_fixture_exclusion();

ALTER TABLE imbalance.p06_release ADD COLUMN worker_seen timestamptz;
CREATE FUNCTION imbalance.p06_heartbeat(h text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 UPDATE imbalance.p06_release SET worker_seen=clock_timestamp() WHERE digest=h AND NOT revoked AND expires_at>clock_timestamp();
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION imbalance.p06_heartbeat(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION imbalance.p06_heartbeat(text) TO imbalance_worker;
CREATE OR REPLACE FUNCTION imbalance.m03_get_execution(p_org uuid,p_emp uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE e imbalance.employments%ROWTYPE; p imbalance.m03_execution_pins%ROWTYPE; state text; blocker text; payload jsonb;
BEGIN
 IF NOT imbalance.is_member(p_org) AND NOT imbalance.is_owner(p_org) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO e FROM imbalance.employments WHERE organization_id=p_org AND id=p_emp;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT x.* INTO p FROM imbalance.m03_execution_pins x JOIN imbalance.m03_current_execution c ON c.pin_id=x.id WHERE c.employment_id=p_emp AND c.organization_id=p_org;
 IF FOUND THEN payload:=jsonb_build_object('id',p.id,'artifactId',p.artifact_id,'artifactDigest',p.artifact_digest,'versionId',p.version_id,'versionFingerprint',p.version_fingerprint,'employmentRevision',p.employment_revision,'deploymentRevision',p.deployment_revision,'grants',p.grants,'budgets',p.budgets,'createdAt',to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')); END IF;
 state:=CASE WHEN e.status IN ('terminated','suspended') THEN e.status WHEN p.id IS NULL THEN 'unconfigured' WHEN NOT imbalance.m03_pin_current(p.id) THEN 'stale' ELSE 'blocked' END;
 blocker:=CASE WHEN state='unconfigured' THEN 'configuration_required' WHEN state='blocked' THEN 'sandbox_verification_required' WHEN state='stale' THEN 'authority_stale' ELSE NULL END;
 IF state='blocked' AND EXISTS(SELECT 1 FROM imbalance.p06_release WHERE NOT revoked AND expires_at>clock_timestamp()
 AND worker_seen>clock_timestamp()-interval '30 seconds') THEN
  RETURN jsonb_build_object('status','configured','pin',payload,'runtimeAvailable',true,'blocker',NULL);
 END IF;
 RETURN jsonb_build_object('status',state,'pin',payload,'runtimeAvailable',false,'blocker',blocker);
END $$;
