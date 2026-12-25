-- M03 additive registry. M02 configuration-only versions remain inert.
SET LOCAL search_path TO pg_catalog, imbalance;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='imbalance_worker') THEN
  RAISE EXCEPTION 'Restricted imbalance_worker role must be provisioned before M03 migration';
 END IF;
END $$;
GRANT USAGE ON SCHEMA imbalance TO imbalance_worker;
CREATE FUNCTION imbalance.m03_budget_valid(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE k text; n numeric;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR NOT p ?& ARRAY['maxCostMicros','maxTokens','maxToolCalls','maxSeconds','maxComputeSeconds','maxStorageBytes']
 OR p-ARRAY['maxCostMicros','maxTokens','maxToolCalls','maxSeconds','maxComputeSeconds','maxStorageBytes']<>'{}'::jsonb THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['maxCostMicros','maxTokens','maxToolCalls','maxSeconds','maxComputeSeconds','maxStorageBytes'] LOOP
  IF jsonb_typeof(p->k)<>'number' THEN RETURN false; END IF;
  n:=(p->>k)::numeric;
  IF n<>trunc(n) OR NOT (CASE k WHEN 'maxCostMicros' THEN n BETWEEN 0 AND 100000000
   WHEN 'maxTokens' THEN n BETWEEN 0 AND 10000000 WHEN 'maxToolCalls' THEN n BETWEEN 0 AND 10000
   WHEN 'maxSeconds' THEN n BETWEEN 0 AND 86400 WHEN 'maxComputeSeconds' THEN n BETWEEN 0 AND 345600
   WHEN 'maxStorageBytes' THEN n BETWEEN 0 AND 104857600 ELSE false END) THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;
CREATE FUNCTION imbalance.m03_source_valid(p_repo bigint,p_name text,p_commit text,p_entry text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(p_repo BETWEEN 1 AND 9007199254740991 AND p_name ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$'
 AND strpos(p_name,'..')=0 AND p_commit ~ '^[0-9a-f]{40}$' AND length(p_entry)<=240
 AND p_entry ~ '^([A-Za-z0-9_-][A-Za-z0-9_.-]*/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(js|mjs)$' AND strpos(p_entry,'..')=0,false)
$$;
-- Actual installation authorization is an operator-controlled, expiring receipt,
-- not a user supplied URL/claim. No publicly callable grant creation exists.
CREATE TABLE imbalance.m03_repository_grants(
 creator_id uuid NOT NULL REFERENCES imbalance.users(id), repository_id bigint NOT NULL,
 repository text NOT NULL, installation_id bigint NOT NULL CHECK(installation_id>0),
 verified_at timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK(expires_at>verified_at),
 revoked_at timestamptz, PRIMARY KEY(creator_id,repository_id),
 CHECK(imbalance.m03_source_valid(repository_id,repository,repeat('0',40),'agent.mjs'))
);
ALTER TABLE imbalance.m03_repository_grants ENABLE ROW LEVEL SECURITY;
CREATE TABLE imbalance.m03_artifact_builds(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), agent_id uuid NOT NULL, creator_id uuid NOT NULL,
 repository_id bigint NOT NULL, repository text NOT NULL, source_commit text NOT NULL, entrypoint text NOT NULL,
 request_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL CHECK(status IN ('blocked','queued','building','ready','failed','reconciliation_required')),
 reason text CHECK(reason IN ('github_authorization_required','sandbox_verification_required','build_failed','outcome_unknown')),
 artifact_id uuid, build_fence uuid, UNIQUE(creator_id,request_id), UNIQUE(id,agent_id,creator_id),
 FOREIGN KEY(agent_id,creator_id) REFERENCES imbalance.agents(id,creator_id),
 CHECK(imbalance.m03_source_valid(repository_id,repository,source_commit,entrypoint)),
 CHECK((status='ready')=(artifact_id IS NOT NULL)),
 CHECK((status='building')=(build_fence IS NOT NULL)),
 CHECK((status IN ('blocked','failed','reconciliation_required'))=(reason IS NOT NULL))
);
ALTER TABLE imbalance.m03_artifact_builds ENABLE ROW LEVEL SECURITY;
CREATE TABLE imbalance.m03_artifacts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), build_id uuid NOT NULL UNIQUE, agent_id uuid NOT NULL, creator_id uuid NOT NULL,
 digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'), manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object' AND octet_length(manifest::text)<=1048576),
 files jsonb NOT NULL CHECK(jsonb_typeof(files)='array' AND octet_length(files::text)<=45000000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(build_id,agent_id,creator_id) REFERENCES imbalance.m03_artifact_builds(id,agent_id,creator_id),
 UNIQUE(id,agent_id,digest), UNIQUE(id,build_id)
);
ALTER TABLE imbalance.m03_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.m03_artifact_builds ADD CONSTRAINT m03_build_artifact_scope FOREIGN KEY(artifact_id,id) REFERENCES imbalance.m03_artifacts(id,build_id);
CREATE TRIGGER m03_artifact_immutable BEFORE UPDATE OR DELETE ON imbalance.m03_artifacts FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE TABLE imbalance.m03_execution_pins(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, employment_id uuid NOT NULL, deployment_id uuid NOT NULL,
 deployment_revision integer NOT NULL CHECK(deployment_revision BETWEEN 1 AND 256), employment_revision integer NOT NULL CHECK(employment_revision>0),
 agent_id uuid NOT NULL, version_id uuid NOT NULL, version_fingerprint text NOT NULL,
 artifact_id uuid NOT NULL, artifact_digest text NOT NULL, credential_id uuid NOT NULL, credential_revision integer NOT NULL CHECK(credential_revision>0),
 grants jsonb NOT NULL CHECK(imbalance.m02_tool_ids_valid(grants) AND grants=imbalance.m02_sorted_tools(grants)),
 budgets jsonb NOT NULL CHECK(imbalance.m03_budget_valid(budgets)), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(deployment_id,employment_id,organization_id) REFERENCES imbalance.deployments(id,employment_id,organization_id),
 FOREIGN KEY(employment_id,organization_id,agent_id) REFERENCES imbalance.employments(id,organization_id,agent_id),
 FOREIGN KEY(deployment_id,deployment_revision) REFERENCES imbalance.deployment_revisions(deployment_id,revision),
 FOREIGN KEY(version_id,agent_id,version_fingerprint) REFERENCES imbalance.agent_versions(id,agent_id,fingerprint),
 FOREIGN KEY(artifact_id,agent_id,artifact_digest) REFERENCES imbalance.m03_artifacts(id,agent_id,digest),
 FOREIGN KEY(credential_id) REFERENCES imbalance.provider_connections(id), UNIQUE(id,organization_id,employment_id)
);
ALTER TABLE imbalance.m03_execution_pins ENABLE ROW LEVEL SECURITY;
CREATE TRIGGER m03_pin_immutable BEFORE UPDATE OR DELETE ON imbalance.m03_execution_pins FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE TABLE imbalance.m03_current_execution(
 organization_id uuid NOT NULL, employment_id uuid PRIMARY KEY, pin_id uuid NOT NULL UNIQUE,
 FOREIGN KEY(pin_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id)
);
ALTER TABLE imbalance.m03_current_execution ENABLE ROW LEVEL SECURITY;
CREATE TABLE imbalance.m03_execution_intents(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES imbalance.users(id),
 organization_id uuid NOT NULL, employment_id uuid NOT NULL, agent_id uuid NOT NULL, deployment_id uuid NOT NULL,
 version_id uuid NOT NULL, version_fingerprint text NOT NULL, artifact_id uuid NOT NULL, artifact_digest text NOT NULL,
 employment_revision integer NOT NULL, deployment_revision integer NOT NULL, credential_id uuid NOT NULL, credential_revision integer NOT NULL,
 previous_pin_id uuid, grants jsonb NOT NULL CHECK(imbalance.m02_tool_ids_valid(grants)), budgets jsonb NOT NULL CHECK(imbalance.m03_budget_valid(budgets)),
 request_id uuid NOT NULL, created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK(expires_at>created_at),
 consumed_at timestamptz, confirmed_id uuid, confirmation_request_id uuid,
 FOREIGN KEY(deployment_id,employment_id,organization_id) REFERENCES imbalance.deployments(id,employment_id,organization_id),
 FOREIGN KEY(employment_id,organization_id,agent_id) REFERENCES imbalance.employments(id,organization_id,agent_id),
 FOREIGN KEY(version_id,agent_id,version_fingerprint) REFERENCES imbalance.agent_versions(id,agent_id,fingerprint),
 FOREIGN KEY(artifact_id,agent_id,artifact_digest) REFERENCES imbalance.m03_artifacts(id,agent_id,digest),
 FOREIGN KEY(previous_pin_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id),
 FOREIGN KEY(confirmed_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id),
 UNIQUE(organization_id,request_id),UNIQUE(organization_id,confirmation_request_id),
 CHECK((consumed_at IS NULL AND confirmed_id IS NULL AND confirmation_request_id IS NULL) OR
 (consumed_at<expires_at AND confirmed_id IS NOT NULL AND confirmation_request_id IS NOT NULL))
);
ALTER TABLE imbalance.m03_execution_intents ENABLE ROW LEVEL SECURITY;
-- Current pin is a pure authority predicate, NOT evidence of live provider readiness.
-- Fresh model compatibility and valid probe required independently before inference.
CREATE FUNCTION imbalance.m03_pin_current(p_pin uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT EXISTS(SELECT 1 FROM imbalance.m03_execution_pins p
 JOIN imbalance.m03_current_execution c ON c.pin_id=p.id AND c.employment_id=p.employment_id AND c.organization_id=p.organization_id
 JOIN imbalance.employments e ON e.id=p.employment_id AND e.organization_id=p.organization_id AND e.agent_id=p.agent_id
 JOIN imbalance.deployments d ON d.id=p.deployment_id AND d.employment_id=e.id AND d.organization_id=e.organization_id
 JOIN imbalance.deployment_revisions r ON r.id=d.current_revision_id AND r.deployment_id=d.id
 JOIN imbalance.agent_versions v ON v.id=p.version_id AND v.agent_id=e.agent_id AND v.fingerprint=p.version_fingerprint
 JOIN imbalance.provider_connections pc ON pc.id=p.credential_id AND pc.id=v.credential_id AND pc.creator_id=v.creator_id
 JOIN imbalance.m03_artifacts ar ON ar.id=p.artifact_id AND ar.agent_id=e.agent_id AND ar.digest=p.artifact_digest
 JOIN imbalance.m03_artifact_builds b ON b.id=ar.build_id AND b.artifact_id=ar.id AND b.status='ready'
 JOIN imbalance.m03_repository_grants g ON g.creator_id=b.creator_id AND g.repository_id=b.repository_id AND g.repository=b.repository
 WHERE p.id=p_pin AND e.status='active' AND e.revision=p.employment_revision AND d.state='draft'
 AND r.revision=p.deployment_revision AND r.employment_revision=e.revision AND r.version_id=v.id AND r.fingerprint=v.fingerprint
 AND r.credential_revision=p.credential_revision AND pc.revision=p.credential_revision AND pc.state='ready'
 AND v.state='published' AND r.grants @> p.grants AND v.config->'capabilities' @> p.grants
 AND g.revoked_at IS NULL AND g.verified_at<=clock_timestamp() AND g.expires_at>clock_timestamp())
$$;
CREATE FUNCTION imbalance.m03_build_projection(p_agent uuid,p_build uuid DEFAULT NULL) RETURNS TABLE(
 id uuid,agent_id uuid,repository_id bigint,repository text,source_commit text,entrypoint text,status text,reason text,artifact_id uuid,artifact_digest text,created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor();
BEGIN
 IF NOT EXISTS(SELECT 1 FROM imbalance.agents x WHERE x.id=p_agent AND x.creator_id=a) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN QUERY SELECT b.id,b.agent_id,b.repository_id,b.repository,b.source_commit,b.entrypoint,b.status,b.reason,b.artifact_id,ar.digest,b.created_at
 FROM imbalance.m03_artifact_builds b LEFT JOIN imbalance.m03_artifacts ar ON ar.id=b.artifact_id
 WHERE b.agent_id=p_agent AND b.creator_id=a AND (p_build IS NULL OR b.id=p_build) ORDER BY b.created_at DESC,b.id LIMIT 50;
END $$;
CREATE FUNCTION imbalance.m03_request_build(p_agent uuid,p_repo bigint,p_name text,p_commit text,p_entry text,p_request uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); b imbalance.m03_artifact_builds%ROWTYPE; why text;
BEGIN
 IF p_request IS NULL OR NOT imbalance.m03_source_valid(p_repo,p_name,p_commit,p_entry) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.agents x WHERE x.id=p_agent AND x.creator_id=a) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
 SELECT * INTO b FROM imbalance.m03_artifact_builds WHERE creator_id=a AND request_id=p_request;
 IF FOUND THEN
  IF (b.agent_id,b.repository_id,b.repository,b.source_commit,b.entrypoint) IS DISTINCT FROM (p_agent,p_repo,p_name,p_commit,p_entry) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN b.id;
 END IF;
 IF (SELECT count(*) FROM imbalance.m03_artifact_builds WHERE creator_id=a)>=256 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 why:=CASE WHEN EXISTS(SELECT 1 FROM imbalance.m03_repository_grants g WHERE g.creator_id=a AND g.repository_id=p_repo AND g.repository=p_name AND g.revoked_at IS NULL AND g.verified_at<=clock_timestamp() AND g.expires_at>clock_timestamp()) THEN 'sandbox_verification_required' ELSE 'github_authorization_required' END;
 INSERT INTO imbalance.m03_artifact_builds(agent_id,creator_id,repository_id,repository,source_commit,entrypoint,request_id,status,reason)
 VALUES(p_agent,a,p_repo,p_name,p_commit,p_entry,p_request,'blocked',why) RETURNING id INTO b.id;
 PERFORM imbalance.audit(a,NULL,a,'artifact.build_requested',b.id); RETURN b.id;
END $$;
CREATE FUNCTION imbalance.m03_list_artifacts(p_org uuid,p_emp uuid) RETURNS TABLE(id uuid,artifact_digest text,source_commit text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); e imbalance.employments%ROWTYPE;
BEGIN
 SELECT * INTO e FROM imbalance.employments WHERE organization_id=p_org AND imbalance.employments.id=p_emp;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN QUERY SELECT ar.id,ar.digest,b.source_commit FROM imbalance.m03_artifacts ar JOIN imbalance.m03_artifact_builds b ON b.id=ar.build_id AND b.status='ready'
 JOIN imbalance.m03_repository_grants g ON g.creator_id=b.creator_id AND g.repository_id=b.repository_id AND g.repository=b.repository AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp()
 WHERE ar.agent_id=e.agent_id ORDER BY ar.created_at DESC LIMIT 50;
END $$;
-- Lock scope and recheck current exact M02 pin, credential, artifact and grant.
CREATE FUNCTION imbalance.m03_lock_execution(p_org uuid,p_emp uuid,p_artifact uuid,p_digest text,p_version uuid,p_fingerprint text,
 p_emp_rev integer,p_dep_rev integer,p_previous uuid,p_grants jsonb,p_budgets jsonb) RETURNS TABLE(deployment_id uuid,agent_id uuid,credential_id uuid,credential_revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); binding record; current_pin uuid; r imbalance.deployment_revisions%ROWTYPE;
BEGIN
 IF p_artifact IS NULL OR p_digest IS NULL OR p_version IS NULL OR p_fingerprint IS NULL OR NOT imbalance.m03_budget_valid(p_budgets)
 OR NOT imbalance.m02_tool_ids_valid(p_grants) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO binding FROM imbalance.m02_lock_binding(p_org,p_emp,p_version,p_emp_rev,p_dep_rev,p_grants);
 SELECT x.pin_id INTO current_pin FROM imbalance.m03_current_execution x WHERE x.employment_id=p_emp AND x.organization_id=p_org FOR UPDATE;
 IF current_pin IS DISTINCT FROM p_previous THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT dr.* INTO r FROM imbalance.deployment_revisions dr JOIN imbalance.deployments d ON d.current_revision_id=dr.id WHERE d.id=binding.deployment_id;
 IF NOT FOUND OR (r.revision,r.employment_revision,r.version_id,r.fingerprint,r.credential_revision) IS DISTINCT FROM
 (p_dep_rev,p_emp_rev,p_version,p_fingerprint,binding.credential_revision) OR NOT r.grants @> p_grants OR binding.fingerprint<>p_fingerprint
 THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.m03_artifacts ar JOIN imbalance.m03_artifact_builds b ON b.id=ar.build_id AND b.status='ready' AND b.artifact_id=ar.id
 JOIN imbalance.m03_repository_grants g ON g.creator_id=b.creator_id AND g.repository_id=b.repository_id AND g.repository=b.repository
 WHERE ar.id=p_artifact AND ar.agent_id=binding.agent_id AND ar.digest=p_digest AND g.revoked_at IS NULL AND g.verified_at<=clock_timestamp() AND g.expires_at>clock_timestamp())
 THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN QUERY SELECT binding.deployment_id,binding.agent_id,binding.credential_id,binding.credential_revision;
END $$;
CREATE FUNCTION imbalance.m03_prepare_execution(p_org uuid,p_emp uuid,p_artifact uuid,p_digest text,p_version uuid,p_fingerprint text,
 p_emp_rev integer,p_dep_rev integer,p_previous uuid,p_grants jsonb,p_budgets jsonb,p_request uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); b record; i imbalance.m03_execution_intents%ROWTYPE; t timestamptz;
BEGIN
 IF p_request IS NULL OR NOT imbalance.m02_tool_ids_valid(p_grants) OR NOT imbalance.m03_budget_valid(p_budgets) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 p_grants:=imbalance.m02_sorted_tools(p_grants);
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO i FROM imbalance.m03_execution_intents WHERE organization_id=p_org AND request_id=p_request;
 IF FOUND THEN
  IF (i.employment_id,i.artifact_id,i.artifact_digest,i.version_id,i.version_fingerprint,i.employment_revision,i.deployment_revision,i.previous_pin_id,i.grants,i.budgets)
   IS DISTINCT FROM (p_emp,p_artifact,p_digest,p_version,p_fingerprint,p_emp_rev,p_dep_rev,p_previous,p_grants,p_budgets) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN i.id;
 END IF;
 IF (SELECT count(*) FROM imbalance.m03_execution_intents WHERE organization_id=p_org)>=256 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 SELECT * INTO b FROM imbalance.m03_lock_execution(p_org,p_emp,p_artifact,p_digest,p_version,p_fingerprint,p_emp_rev,p_dep_rev,p_previous,p_grants,p_budgets);
 t:=clock_timestamp();
 INSERT INTO imbalance.m03_execution_intents(owner_id,organization_id,employment_id,agent_id,deployment_id,version_id,version_fingerprint,artifact_id,artifact_digest,
 employment_revision,deployment_revision,credential_id,credential_revision,previous_pin_id,grants,budgets,request_id,created_at,expires_at)
 VALUES(a,p_org,p_emp,b.agent_id,b.deployment_id,p_version,p_fingerprint,p_artifact,p_digest,p_emp_rev,p_dep_rev,b.credential_id,b.credential_revision,p_previous,p_grants,p_budgets,p_request,t,t+interval '5 minutes') RETURNING id INTO i.id;
 PERFORM imbalance.audit(a,p_org,NULL,'execution.intent_created',i.id);RETURN i.id;
END $$;
CREATE FUNCTION imbalance.m03_execution_intent(p_org uuid,p_emp uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); i imbalance.m03_execution_intents%ROWTYPE;
BEGIN
 SELECT * INTO i FROM imbalance.m03_execution_intents WHERE id=p_id AND organization_id=p_org AND employment_id=p_emp AND owner_id=a;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN jsonb_build_object('id',i.id,'artifactId',i.artifact_id,'artifactDigest',i.artifact_digest,'versionId',i.version_id,'versionFingerprint',i.version_fingerprint,
 'employmentRevision',i.employment_revision,'deploymentRevision',i.deployment_revision,'previousPinId',i.previous_pin_id,'grants',i.grants,'budgets',i.budgets,
 'expiresAt',to_char(i.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'consumedAt',to_char(i.consumed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
END $$;
CREATE FUNCTION imbalance.m03_confirm_execution(p_org uuid,p_emp uuid,p_intent uuid,p_request uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); i imbalance.m03_execution_intents%ROWTYPE; b record; pin uuid; t timestamptz;
BEGIN
 IF p_request IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO i FROM imbalance.m03_execution_intents WHERE id=p_intent AND organization_id=p_org AND employment_id=p_emp AND owner_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF i.consumed_at IS NOT NULL THEN
  IF i.confirmation_request_id IS DISTINCT FROM p_request THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
  IF NOT imbalance.m03_pin_current(i.confirmed_id) THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
  RETURN i.confirmed_id;
 END IF;
 IF i.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.m03_execution_intents WHERE organization_id=p_org AND confirmation_request_id=p_request) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO b FROM imbalance.m03_lock_execution(p_org,p_emp,i.artifact_id,i.artifact_digest,i.version_id,i.version_fingerprint,i.employment_revision,i.deployment_revision,i.previous_pin_id,i.grants,i.budgets);
 t:=clock_timestamp();
 IF i.expires_at<=t THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 IF (b.deployment_id,b.agent_id,b.credential_id,b.credential_revision) IS DISTINCT FROM (i.deployment_id,i.agent_id,i.credential_id,i.credential_revision) THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m03_execution_pins(organization_id,employment_id,deployment_id,deployment_revision,employment_revision,agent_id,version_id,version_fingerprint,artifact_id,artifact_digest,credential_id,credential_revision,grants,budgets)
 VALUES(p_org,p_emp,i.deployment_id,i.deployment_revision,i.employment_revision,i.agent_id,i.version_id,i.version_fingerprint,i.artifact_id,i.artifact_digest,i.credential_id,i.credential_revision,i.grants,i.budgets) RETURNING id INTO pin;
 INSERT INTO imbalance.m03_current_execution(organization_id,employment_id,pin_id) VALUES(p_org,p_emp,pin)
 ON CONFLICT(employment_id) DO UPDATE SET pin_id=EXCLUDED.pin_id;
 UPDATE imbalance.m03_execution_intents SET consumed_at=t,confirmed_id=pin,confirmation_request_id=p_request WHERE id=i.id;
 PERFORM imbalance.audit(a,p_org,NULL,'execution.configuration_approved',pin);RETURN pin;
END $$;
CREATE FUNCTION imbalance.m03_get_execution(p_org uuid,p_emp uuid) RETURNS jsonb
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
 RETURN jsonb_build_object('status',state,'pin',payload,'runtimeAvailable',false,'blocker',blocker);
END $$;
-- No broad defaults. Existing runtime boundary exact function grants preserved.
REVOKE ALL ON ALL TABLES IN SCHEMA imbalance FROM PUBLIC,imbalance_worker;
REVOKE ALL ON FUNCTION imbalance.m03_budget_valid(jsonb),imbalance.m03_source_valid(bigint,text,text,text),imbalance.m03_pin_current(uuid),
 imbalance.m03_lock_execution(uuid,uuid,uuid,text,uuid,text,integer,integer,uuid,jsonb,jsonb) FROM PUBLIC,imbalance_app,imbalance_worker;
REVOKE ALL ON FUNCTION imbalance.m03_build_projection(uuid,uuid),imbalance.m03_request_build(uuid,bigint,text,text,text,uuid),imbalance.m03_list_artifacts(uuid,uuid),
 imbalance.m03_prepare_execution(uuid,uuid,uuid,text,uuid,text,integer,integer,uuid,jsonb,jsonb,uuid),imbalance.m03_execution_intent(uuid,uuid,uuid),
 imbalance.m03_confirm_execution(uuid,uuid,uuid,uuid),imbalance.m03_get_execution(uuid,uuid) FROM PUBLIC,imbalance_worker;
GRANT EXECUTE ON FUNCTION imbalance.m03_build_projection(uuid,uuid),imbalance.m03_request_build(uuid,bigint,text,text,text,uuid),imbalance.m03_list_artifacts(uuid,uuid),
 imbalance.m03_prepare_execution(uuid,uuid,uuid,text,uuid,text,integer,integer,uuid,jsonb,jsonb,uuid),imbalance.m03_execution_intent(uuid,uuid,uuid),
 imbalance.m03_confirm_execution(uuid,uuid,uuid,uuid),imbalance.m03_get_execution(uuid,uuid) TO imbalance_app;
