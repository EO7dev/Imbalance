-- M06: independent trust staging. No live runtime or private holdout approval
-- exists in this release. Synthetic reports are NOT certificates or work credit.
SET LOCAL search_path=pg_catalog,imbalance;
DO $$
DECLARE r record;
BEGIN
 SELECT * INTO r FROM pg_roles WHERE rolname='imbalance_evaluator';
 IF NOT FOUND OR NOT r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
 OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) THEN
  RAISE EXCEPTION 'Restricted imbalance_evaluator role must be provisioned without memberships before M06 migration';
 END IF;
 IF has_database_privilege('imbalance_evaluator',current_database(),'CREATE')
 OR EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('imbalance','public') AND (n.nspowner=r.oid OR has_schema_privilege('imbalance_evaluator',n.oid,'CREATE')))
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='imbalance' AND (c.relowner=r.oid OR (c.relkind IN ('r','p') AND (has_table_privilege('imbalance_evaluator',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege('imbalance_evaluator',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))))
 OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND (p.proowner=r.oid OR has_function_privilege('imbalance_evaluator',p.oid,'EXECUTE'))) THEN
  RAISE EXCEPTION 'Evaluator has unexpected prior schema privileges';
 END IF;
END $$;
GRANT USAGE ON SCHEMA imbalance TO imbalance_evaluator;

CREATE FUNCTION imbalance.m06_uuid(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(jsonb_typeof(v)='string' AND v#>>'{}' ~* '^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$',false)
$$;
CREATE FUNCTION imbalance.m06_hash(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(jsonb_typeof(v)='string' AND v#>>'{}' ~ '^[0-9a-f]{64}$',false)
$$;
CREATE FUNCTION imbalance.m06_candidate_valid(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(v,ARRAY['versionId','artifactId','snapshotId']) AND imbalance.m06_uuid(v->'versionId') AND imbalance.m06_uuid(v->'artifactId')
   AND (v->'snapshotId'='null'::jsonb OR imbalance.m06_uuid(v->'snapshotId')),false)
$$;
CREATE FUNCTION imbalance.m06_request_valid(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(v,ARRAY['candidate','baseline']) AND imbalance.m06_candidate_valid(v->'candidate')
 AND (v->'baseline'='null'::jsonb OR imbalance.m06_candidate_valid(v->'baseline')),false)
$$;
CREATE FUNCTION imbalance.m06_metrics_valid(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE k text; n integer;
BEGIN
 IF NOT imbalance.m05_exact(v,ARRAY['trials','successful','accurate','reliable','securityViolations','interventions','appropriateRefusals','unknown','costMicros','elapsedMs'])
 OR NOT imbalance.m05_int(v->'trials',0,256) OR NOT imbalance.m05_int(v->'costMicros',0,1000000000) OR NOT imbalance.m05_int(v->'elapsedMs',0,1000000000) THEN RETURN false; END IF;
 n:=(v->>'trials')::numeric::integer;
 FOREACH k IN ARRAY ARRAY['successful','accurate','reliable','securityViolations','interventions','appropriateRefusals','unknown'] LOOP
  IF NOT imbalance.m05_int(v->k,0,n) THEN RETURN false; END IF;
 END LOOP;
 RETURN (v->>'successful')::numeric+(v->>'unknown')::numeric<=n
 AND (v->>'successful')::numeric<=(v->>'accurate')::numeric AND (v->>'accurate')::numeric<=(v->>'reliable')::numeric
 AND (v->>'appropriateRefusals')::numeric<=(v->>'successful')::numeric
 AND (v->>'reliable')::numeric+(v->>'unknown')::numeric<=n
 AND (v->>'successful')::numeric+(v->>'securityViolations')::numeric<=n
 AND (v->>'successful')::numeric+(v->>'interventions')::numeric<=n;
END $$;
-- Exact two-sided sign test for the bounded number of independent cases.
-- Receipts are still synthetic and this cannot certify a real agent.
CREATE FUNCTION imbalance.m06_sign_test(w integer,l integer) RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE n integer:=w+l; k integer:=least(w,l); x numeric:=1; acc numeric:=1;
BEGIN
 IF w IS NULL OR l IS NULL OR w<0 OR l<0 OR n>32 THEN RETURN NULL; END IF;
 IF n=0 THEN RETURN 1; END IF;
 FOR i IN 1..k LOOP x:=x*(n-i+1)/i; acc:=acc+x; END LOOP;
 RETURN least(1,2*acc/power(2::numeric,n));
END $$;
CREATE FUNCTION imbalance.m06_report_valid(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE c jsonb; n integer; sec integer; b jsonb; m jsonb; verdict text; expected integer; nc integer; repeats integer; wins integer; losses integer; p numeric;
BEGIN
 IF NOT imbalance.m05_exact(v,ARRAY['bindingDigest','baselineBindingDigest','suiteDigest','evaluatorDigest','evidenceDigest','budgetDigest','caseCount','repetitionsPerCase','mode','metrics','baselineMetrics','comparison','verdict'])
 OR NOT imbalance.m06_hash(v->'bindingDigest') OR NOT imbalance.m06_hash(v->'suiteDigest') OR NOT imbalance.m06_hash(v->'evaluatorDigest') OR NOT imbalance.m06_hash(v->'evidenceDigest') OR NOT imbalance.m06_hash(v->'budgetDigest')
 OR NOT imbalance.m05_int(v->'caseCount',1,32) OR NOT imbalance.m05_int(v->'repetitionsPerCase',2,8)
 OR NOT coalesce(v->'baselineBindingDigest'='null'::jsonb OR imbalance.m06_hash(v->'baselineBindingDigest'),false)
 OR v->'mode' IS DISTINCT FROM '"synthetic_fixture"'::jsonb OR NOT imbalance.m06_metrics_valid(v->'metrics')
 OR NOT coalesce(v->>'verdict' IN('passed_fixture','failed_fixture','insufficient_evidence','security_blocked'),false) THEN RETURN false; END IF;
 nc:=(v->>'caseCount')::numeric::integer; repeats:=(v->>'repetitionsPerCase')::numeric::integer; expected:=nc*repeats;
 m:=v->'metrics'; b:=v->'baselineMetrics'; c:=v->'comparison'; verdict:=v->>'verdict';
 IF (m->>'trials')::numeric>expected THEN RETURN false; END IF;
 sec:=(m->>'securityViolations')::numeric::integer;
 IF v->'baselineBindingDigest'='null'::jsonb THEN
  IF b<>'null'::jsonb OR c<>'null'::jsonb THEN RETURN false; END IF;
  RETURN verdict=CASE WHEN sec>0 THEN 'security_blocked' WHEN (m->>'trials')::numeric-(m->>'unknown')::numeric>(m->>'successful')::numeric THEN 'failed_fixture'
   WHEN (m->>'trials')::numeric=expected AND (m->>'successful')::numeric=expected AND (m->>'unknown')::numeric=0 THEN 'passed_fixture' ELSE 'insufficient_evidence' END;
 END IF;
 IF NOT imbalance.m06_metrics_valid(b) OR NOT imbalance.m05_exact(c,ARRAY['paired','improved','regressed','unchanged','caseWins','caseLosses','signTestP','verdict']) THEN RETURN false; END IF;
 IF (b->>'trials')::numeric>expected THEN RETURN false; END IF;
 sec:=sec+(b->>'securityViolations')::numeric::integer;
 IF NOT imbalance.m05_int(c->'paired',0,least((m->>'trials')::numeric::integer-(m->>'unknown')::numeric::integer,(b->>'trials')::numeric::integer-(b->>'unknown')::numeric::integer))
 OR NOT coalesce(c->>'verdict' IN('improved','regressed','inconclusive','security_blocked'),false) THEN RETURN false; END IF;
 n:=(c->>'paired')::numeric::integer;
 IF NOT imbalance.m05_int(c->'improved',0,n) OR NOT imbalance.m05_int(c->'regressed',0,n) OR NOT imbalance.m05_int(c->'unchanged',0,n)
 OR NOT imbalance.m05_int(c->'caseWins',0,nc) OR NOT imbalance.m05_int(c->'caseLosses',0,nc) OR jsonb_typeof(c->'signTestP') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
 wins:=(c->>'caseWins')::numeric::integer; losses:=(c->>'caseLosses')::numeric::integer; p:=(c->>'signTestP')::numeric;
 IF wins+losses>nc OR wins>(c->>'improved')::numeric OR losses>(c->>'regressed')::numeric OR p<0 OR p>1 OR abs(p-imbalance.m06_sign_test(wins,losses))>0.000000000001 THEN RETURN false; END IF;
 IF (c->>'improved')::numeric+(c->>'regressed')::numeric+(c->>'unchanged')::numeric<>n OR ((sec>0) IS DISTINCT FROM (c->>'verdict'='security_blocked')) THEN RETURN false; END IF;
 IF verdict<>(CASE WHEN sec>0 THEN 'security_blocked' WHEN (m->>'trials')::numeric-(m->>'unknown')::numeric>(m->>'successful')::numeric THEN 'failed_fixture'
  WHEN (m->>'trials')::numeric=expected AND (m->>'successful')::numeric=expected AND (m->>'unknown')::numeric=0 AND (b->>'trials')::numeric=expected AND (b->>'unknown')::numeric=0 AND n=expected THEN 'passed_fixture' ELSE 'insufficient_evidence' END) THEN RETURN false; END IF;
 IF c->>'verdict' IN('improved','regressed') AND (n<>expected OR (m->>'trials')::numeric<>expected OR (b->>'trials')::numeric<>expected OR (m->>'unknown')::numeric<>0 OR (b->>'unknown')::numeric<>0 OR p>0.05) THEN RETURN false; END IF;
 IF c->>'verdict'='improved' AND (wins<=losses OR (c->>'improved')::numeric<=(c->>'regressed')::numeric OR (m->>'accurate')::numeric<(b->>'accurate')::numeric OR (m->>'reliable')::numeric<(b->>'reliable')::numeric OR (m->>'interventions')::numeric>(b->>'interventions')::numeric) THEN RETURN false; END IF;
 IF c->>'verdict'='regressed' AND (losses<=wins OR (c->>'regressed')::numeric<=(c->>'improved')::numeric) THEN RETURN false; END IF;
 RETURN true;
END $$;
CREATE FUNCTION imbalance.m06_feedback_valid(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(v,ARRAY['runId','ordinal','digest','decision','expectedRevision']) AND imbalance.m06_uuid(v->'runId')
 AND imbalance.m05_int(v->'ordinal',1,10000) AND imbalance.m06_hash(v->'digest')
 AND v->>'decision' IN('accepted','rejected','correction_requested','disputed') AND imbalance.m05_int(v->'expectedRevision',0,1000),false)
$$;
CREATE UNIQUE INDEX m06_snapshot_scope ON imbalance.m05_snapshots(id,agent_id,digest);
CREATE TABLE imbalance.m06_releases(
 agent_id uuid NOT NULL REFERENCES imbalance.agents(id),binding_digest text NOT NULL CHECK(binding_digest~'^[0-9a-f]{64}$'),
 version_id uuid NOT NULL,version_fingerprint text NOT NULL,artifact_id uuid NOT NULL,artifact_digest text NOT NULL,
 snapshot_id uuid,snapshot_digest text,credential_id uuid NOT NULL REFERENCES imbalance.provider_connections(id),credential_revision integer NOT NULL CHECK(credential_revision>0),
 provider text NOT NULL CHECK(provider='openrouter'),model text NOT NULL,endpoint text NOT NULL,capabilities jsonb NOT NULL CHECK(imbalance.m02_tool_ids_valid(capabilities) AND capabilities=imbalance.m02_sorted_tools(capabilities)),
 binding jsonb NOT NULL CHECK(octet_length(binding::text)<=4096),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(agent_id,binding_digest),FOREIGN KEY(version_id,agent_id,version_fingerprint) REFERENCES imbalance.agent_versions(id,agent_id,fingerprint),
 FOREIGN KEY(artifact_id,agent_id,artifact_digest) REFERENCES imbalance.m03_artifacts(id,agent_id,digest),
 FOREIGN KEY(snapshot_id,agent_id,snapshot_digest) REFERENCES imbalance.m05_snapshots(id,agent_id,digest),
 CHECK((snapshot_id IS NULL)=(snapshot_digest IS NULL)),CHECK(binding_digest=imbalance.m05_digest(binding)),
 CHECK(binding=jsonb_build_object('format','m06-release-v1','agentId',agent_id,'versionId',version_id,'versionFingerprint',version_fingerprint,'artifactId',artifact_id,'artifactDigest',artifact_digest,
 'snapshotId',snapshot_id,'snapshotDigest',snapshot_digest,'credentialId',credential_id,'credentialRevision',credential_revision,'provider',provider,'model',model,'endpoint',endpoint,'capabilities',capabilities))
);
CREATE TABLE imbalance.m06_evaluations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agent_id uuid NOT NULL,creator_id uuid NOT NULL,request_id uuid NOT NULL,
 binding_digest text NOT NULL,baseline_binding_digest text,request_args jsonb NOT NULL CHECK(imbalance.m06_request_valid(request_args)),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(agent_id,creator_id) REFERENCES imbalance.agents(id,creator_id), UNIQUE(creator_id,request_id),
 FOREIGN KEY(agent_id,binding_digest) REFERENCES imbalance.m06_releases(agent_id,binding_digest),
 FOREIGN KEY(agent_id,baseline_binding_digest) REFERENCES imbalance.m06_releases(agent_id,binding_digest),
 UNIQUE(id,agent_id,binding_digest),CHECK((request_args->'baseline'='null'::jsonb)=(baseline_binding_digest IS NULL)),
 CHECK(baseline_binding_digest IS NULL OR baseline_binding_digest<>binding_digest)
);
CREATE INDEX m06_evaluations_agent ON imbalance.m06_evaluations(agent_id,created_at DESC,id);
CREATE TABLE imbalance.m06_fixture_reports(
 evaluation_id uuid PRIMARY KEY REFERENCES imbalance.m06_evaluations(id),report jsonb NOT NULL CHECK(imbalance.m06_report_valid(report) AND octet_length(report::text)<=4096),
 evidence_digest text GENERATED ALWAYS AS (report->>'evidenceDigest') STORED UNIQUE NOT NULL,recorded_by name NOT NULL DEFAULT session_user CHECK(recorded_by='imbalance_evaluator'),created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION imbalance.m06_guard_fixture_insert() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF session_user<>'imbalance_evaluator' OR NEW.recorded_by IS DISTINCT FROM session_user THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.m06_evaluations e WHERE e.id=NEW.evaluation_id AND (e.binding_digest,e.baseline_binding_digest) IS NOT DISTINCT FROM (NEW.report->>'bindingDigest',NEW.report->>'baselineBindingDigest')) THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER m06_fixture_insert BEFORE INSERT ON imbalance.m06_fixture_reports FOR EACH ROW EXECUTE FUNCTION imbalance.m06_guard_fixture_insert();
CREATE UNIQUE INDEX m06_run_scope ON imbalance.m03_runs(id,organization_id,employment_id);
CREATE UNIQUE INDEX m06_deliverable_exact ON imbalance.m03_deliverables(run_id,ordinal,digest);
CREATE TABLE imbalance.m06_feedback_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,employment_id uuid NOT NULL,run_id uuid NOT NULL,ordinal integer NOT NULL,
 evidence_digest text NOT NULL,revision integer NOT NULL CHECK(revision BETWEEN 1 AND 1000),decision text NOT NULL CHECK(decision IN('accepted','rejected','correction_requested','disputed')),
 actor_id uuid NOT NULL REFERENCES imbalance.users(id),request_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id),
 FOREIGN KEY(run_id,organization_id,employment_id) REFERENCES imbalance.m03_runs(id,organization_id,employment_id),
 FOREIGN KEY(run_id,ordinal,evidence_digest) REFERENCES imbalance.m03_deliverables(run_id,ordinal,digest),
 UNIQUE(run_id,ordinal,revision),UNIQUE(organization_id,request_id)
);
CREATE INDEX m06_feedback_scope ON imbalance.m06_feedback_events(organization_id,employment_id,created_at DESC,id);
-- Explicit schema reservations for future independently observed live evidence.
-- Neither fixtures nor employer assertions may insert here. Even accidental
-- migration-owner inserts are refused; enabling requires a reviewed migration.
CREATE TABLE imbalance.m06_certificates(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),evaluation_id uuid NOT NULL,agent_id uuid NOT NULL,binding_digest text NOT NULL,
 private_suite_digest text NOT NULL CHECK(private_suite_digest~'^[0-9a-f]{64}$'),evaluator_digest text NOT NULL CHECK(evaluator_digest~'^[0-9a-f]{64}$'),live_evidence_digest text NOT NULL UNIQUE CHECK(live_evidence_digest~'^[0-9a-f]{64}$'),
 issued_at timestamptz NOT NULL,expires_at timestamptz NOT NULL CHECK(expires_at>issued_at),
 FOREIGN KEY(evaluation_id,agent_id,binding_digest) REFERENCES imbalance.m06_evaluations(id,agent_id,binding_digest),
 CONSTRAINT m06_live_certification_disabled CHECK(false)
);
CREATE TABLE imbalance.m06_certificate_revocations(
 certificate_id uuid PRIMARY KEY REFERENCES imbalance.m06_certificates(id),reason text NOT NULL CHECK(reason IN('security_regression','evidence_invalidated','authority_revoked','model_drift')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE imbalance.m06_verified_outcomes(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agent_id uuid NOT NULL, binding_digest text NOT NULL,run_id uuid NOT NULL,organization_id uuid NOT NULL,employment_id uuid NOT NULL,
 ordinal integer NOT NULL,evidence_digest text NOT NULL,verification_digest text NOT NULL UNIQUE CHECK(verification_digest~'^[0-9a-f]{64}$'),
 outcome text NOT NULL CHECK(outcome IN('verified_success','verified_failure','security_incident','appropriate_refusal')),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(agent_id,binding_digest) REFERENCES imbalance.m06_releases(agent_id,binding_digest),
 FOREIGN KEY(employment_id,organization_id,agent_id) REFERENCES imbalance.employments(id,organization_id,agent_id),
 FOREIGN KEY(run_id,organization_id,employment_id) REFERENCES imbalance.m03_runs(id,organization_id,employment_id),
 FOREIGN KEY(run_id,ordinal,evidence_digest) REFERENCES imbalance.m03_deliverables(run_id,ordinal,digest),
 UNIQUE(run_id,ordinal),CONSTRAINT m06_live_career_credit_disabled CHECK(false)
);
DO $$DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['m06_releases','m06_evaluations','m06_fixture_reports','m06_feedback_events','m06_certificates','m06_certificate_revocations','m06_verified_outcomes'] LOOP
  EXECUTE format('ALTER TABLE imbalance.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON imbalance.%I FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator',t);
  EXECUTE format('CREATE TRIGGER m06_immutable BEFORE UPDATE OR DELETE ON imbalance.%I FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes()',t);
 END LOOP;
END $$;

-- Resolve exact immutable material with current provider/authorization and
-- consent checks. Provider lock before version matches M02 lock ordering.
-- This is development registry evidence, NOT proof of actual provider/sandbox.
CREATE FUNCTION imbalance.m06_binding(g uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE v imbalance.agent_versions%ROWTYPE; pc imbalance.provider_connections%ROWTYPE; ar imbalance.m03_artifacts%ROWTYPE; s imbalance.m05_snapshots%ROWTYPE;
BEGIN
 IF NOT imbalance.m06_candidate_valid(b) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO v FROM imbalance.agent_versions WHERE id=(b->>'versionId')::uuid AND agent_id=g;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO pc FROM imbalance.provider_connections WHERE id=v.credential_id AND creator_id=v.creator_id FOR SHARE;
 SELECT * INTO v FROM imbalance.agent_versions WHERE id=(b->>'versionId')::uuid AND agent_id=g FOR SHARE;
 IF NOT FOUND OR v.state<>'published' OR pc.id IS NULL OR pc.state<>'ready' OR (pc.provider,pc.model,pc.endpoint) IS DISTINCT FROM (v.provider,v.model,v.endpoint)
 OR NOT EXISTS(SELECT 1 FROM imbalance.provider_secrets p WHERE p.credential_id=pc.id AND p.creator_id=pc.creator_id AND p.revision=pc.revision) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 SELECT a.* INTO ar FROM imbalance.m03_artifacts a JOIN imbalance.m03_artifact_builds d ON d.id=a.build_id AND d.status='ready' AND d.artifact_id=a.id
 JOIN imbalance.m03_repository_grants r ON r.creator_id=d.creator_id AND r.repository_id=d.repository_id AND r.repository=d.repository
 WHERE a.id=(b->>'artifactId')::uuid AND a.agent_id=g AND a.creator_id=v.creator_id AND r.revoked_at IS NULL AND r.verified_at<=clock_timestamp() AND r.expires_at>clock_timestamp() FOR SHARE OF d,r;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF b->'snapshotId'<>'null'::jsonb THEN
  PERFORM imbalance.m05_lock();
  SELECT * INTO s FROM imbalance.m05_snapshots WHERE id=(b->>'snapshotId')::uuid AND agent_id=g;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF NOT imbalance.m05_snapshot_current(s) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 END IF;
 RETURN jsonb_build_object('format','m06-release-v1','agentId',g,'versionId',v.id,'versionFingerprint',v.fingerprint,'artifactId',ar.id,'artifactDigest',ar.digest,
  'snapshotId',s.id,'snapshotDigest',s.digest,'credentialId',pc.id,'credentialRevision',pc.revision,'provider',v.provider,'model',v.model,'endpoint',v.endpoint,'capabilities',v.config->'capabilities');
END $$;
CREATE FUNCTION imbalance.m06_register_binding(g uuid,b jsonb) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE h text:=imbalance.m05_digest(b); prior jsonb;
BEGIN
 INSERT INTO imbalance.m06_releases(agent_id,binding_digest,version_id,version_fingerprint,artifact_id,artifact_digest,snapshot_id,snapshot_digest,credential_id,credential_revision,provider,model,endpoint,capabilities,binding)
 VALUES(g,h,(b->>'versionId')::uuid,b->>'versionFingerprint',(b->>'artifactId')::uuid,b->>'artifactDigest',(b->>'snapshotId')::uuid,b->>'snapshotDigest',
 (b->>'credentialId')::uuid,(b->>'credentialRevision')::integer,b->>'provider',b->>'model',b->>'endpoint',b->'capabilities',b)
 ON CONFLICT(agent_id,binding_digest) DO NOTHING;
 SELECT binding INTO prior FROM imbalance.m06_releases WHERE agent_id=g AND binding_digest=h;
 IF prior IS DISTINCT FROM b THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN h;
END $$;
CREATE FUNCTION imbalance.m06_candidate_json(x imbalance.m06_releases) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT CASE WHEN x.binding_digest IS NULL THEN 'null'::jsonb ELSE jsonb_build_object('versionId',x.version_id,'artifactId',x.artifact_id,'snapshotId',x.snapshot_id) END
$$;
CREATE FUNCTION imbalance.m06_evaluation_json(x imbalance.m06_evaluations) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',x.id,'agentId',x.agent_id,'candidate',imbalance.m06_candidate_json(c),'baseline',imbalance.m06_candidate_json(b),
 'bindingDigest',x.binding_digest,'baselineBindingDigest',x.baseline_binding_digest,'status',CASE WHEN f.evaluation_id IS NULL THEN 'blocked_live_verification' ELSE 'fixture_evaluated' END,
 'report',f.report,'createdAt',imbalance.m05_time(x.created_at)) FROM imbalance.m06_releases c LEFT JOIN imbalance.m06_releases b ON b.agent_id=x.agent_id AND b.binding_digest=x.baseline_binding_digest
 LEFT JOIN imbalance.m06_fixture_reports f ON f.evaluation_id=x.id WHERE c.agent_id=x.agent_id AND c.binding_digest=x.binding_digest
$$;
CREATE FUNCTION imbalance.m06_request(g uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m05_creator(g); x imbalance.m06_evaluations%ROWTYPE; h text; p text;
BEGIN
 IF k IS NULL OR NOT imbalance.m06_request_valid(b) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 -- Cross-agent keys for one creator also serialize; owner is rechecked after wait.
 PERFORM pg_advisory_xact_lock(606013,hashtext(a::text)); PERFORM imbalance.m05_creator(g);
 SELECT * INTO x FROM imbalance.m06_evaluations WHERE creator_id=a AND request_id=k;
 IF FOUND THEN
  IF x.agent_id IS DISTINCT FROM g OR x.request_args IS DISTINCT FROM b THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN imbalance.m06_evaluation_json(x);
 END IF;
 IF (SELECT count(*) FROM imbalance.m06_evaluations WHERE agent_id=g)>=128 OR (SELECT count(*) FROM imbalance.m06_evaluations WHERE creator_id=a)>=2048 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 h:=imbalance.m06_register_binding(g,imbalance.m06_binding(g,b->'candidate'));
 IF b->'baseline'<>'null'::jsonb THEN p:=imbalance.m06_register_binding(g,imbalance.m06_binding(g,b->'baseline')); END IF;
 IF h=p THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m06_evaluations(agent_id,creator_id,request_id,binding_digest,baseline_binding_digest,request_args) VALUES(g,a,k,h,p,b) RETURNING * INTO x;
 PERFORM imbalance.audit(a,NULL,a,'m06.evaluation.requested',x.id);
 RETURN imbalance.m06_evaluation_json(x);
END $$;
CREATE FUNCTION imbalance.m06_record_fixture(i uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE x imbalance.m06_evaluations%ROWTYPE; p jsonb; h text;
BEGIN
 IF session_user<>'imbalance_evaluator' THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF i IS NULL OR octet_length(b::text)>4096 OR NOT imbalance.m06_report_valid(b) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO x FROM imbalance.m06_evaluations WHERE id=i FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF (b->>'bindingDigest',b->>'baselineBindingDigest') IS DISTINCT FROM (x.binding_digest,x.baseline_binding_digest) THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT report INTO p FROM imbalance.m06_fixture_reports WHERE evaluation_id=i;
 IF FOUND THEN
  IF p IS DISTINCT FROM b THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN imbalance.m06_evaluation_json(x);
 END IF;
 h:=imbalance.m05_digest(imbalance.m06_binding(x.agent_id,x.request_args->'candidate'));
 IF h IS DISTINCT FROM x.binding_digest THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF x.baseline_binding_digest IS NOT NULL THEN
  h:=imbalance.m05_digest(imbalance.m06_binding(x.agent_id,x.request_args->'baseline'));
  IF h IS DISTINCT FROM x.baseline_binding_digest THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 END IF;
 INSERT INTO imbalance.m06_fixture_reports(evaluation_id,report) VALUES(i,b) ON CONFLICT(evidence_digest) DO NOTHING;
 IF NOT FOUND THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN imbalance.m06_evaluation_json(x);
END $$;
CREATE FUNCTION imbalance.m06_profile(g uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('evaluations',coalesce((SELECT jsonb_agg(imbalance.m06_evaluation_json(x) ORDER BY x.created_at DESC,x.id) FROM imbalance.m06_evaluations x WHERE x.agent_id=g),'[]'::jsonb),
 'certifications','[]'::jsonb,'career',jsonb_build_object('verifiedSuccesses',0,'verifiedFailures',0,'securityIncidents',0,'appropriateRefusals',0),'liveVerificationAvailable',false)
$$;
CREATE FUNCTION imbalance.m06_creator_profile(g uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m05_creator(g); RETURN imbalance.m06_profile(g); END $$;
CREATE FUNCTION imbalance.m06_employer_profile(o uuid,e uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE g uuid;
BEGIN PERFORM imbalance.m04_employment_owner(o,e); SELECT agent_id INTO g FROM imbalance.employments WHERE id=e AND organization_id=o;
 RETURN imbalance.m06_profile(g); END $$;

CREATE FUNCTION imbalance.m06_feedback_json(x imbalance.m06_feedback_events) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',x.id,'runId',x.run_id,'ordinal',x.ordinal,'digest',x.evidence_digest,'decision',x.decision,'expectedRevision',x.revision-1,'revision',x.revision,'createdAt',imbalance.m05_time(x.created_at))
$$;
CREATE FUNCTION imbalance.m06_feedback(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); emp imbalance.employments%ROWTYPE; r imbalance.m03_runs%ROWTYPE; x imbalance.m06_feedback_events%ROWTYPE; d imbalance.m03_deliverables%ROWTYPE; rev integer; rid uuid; n integer;
BEGIN
 IF k IS NULL OR NOT imbalance.m06_feedback_valid(b) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM pg_advisory_xact_lock(606014,hashtext(o::text));
 PERFORM 1 FROM imbalance.organizations WHERE id=o FOR SHARE;
 SELECT * INTO emp FROM imbalance.employments WHERE id=e AND organization_id=o FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m04_employment_owner(o,e);
 rid:=(b->>'runId')::uuid; n:=(b->>'ordinal')::numeric::integer;
 SELECT * INTO r FROM imbalance.m03_runs WHERE id=rid AND organization_id=o AND employment_id=e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO d FROM imbalance.m03_deliverables WHERE run_id=rid AND ordinal=n;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF d.digest IS DISTINCT FROM b->>'digest' OR d.digest IS DISTINCT FROM encode(sha256(convert_to(d.content,'UTF8')),'hex') THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF r.state NOT IN('submitted','failed') OR NOT r.cleanup_confirmed OR r.usage IS NULL OR r.receipt->'cleanupConfirmed' IS DISTINCT FROM 'true'::jsonb
 OR r.receipt->>'sandboxId' IS DISTINCT FROM r.sandbox_id OR r.sandbox_id IS NULL OR NOT r.provision_started
 OR NOT EXISTS(SELECT 1 FROM imbalance.m03_tasks t WHERE t.id=r.task_id AND t.state=r.state AND t.organization_id=o AND t.employment_id=e AND t.pin_id=r.pin_id)
 OR (b->>'decision'='accepted' AND r.state<>'submitted') THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO x FROM imbalance.m06_feedback_events WHERE organization_id=o AND request_id=k;
 IF FOUND THEN
  IF (x.actor_id,x.employment_id,x.run_id,x.ordinal,x.evidence_digest,x.decision,x.revision) IS DISTINCT FROM (a,e,rid,n,b->>'digest',b->>'decision',(b->>'expectedRevision')::numeric::integer+1) THEN
   RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  -- Existing exact acknowledgements survive suspension/termination; no new
  -- employer decision may be created without an active employment.
  RETURN imbalance.m06_feedback_json(x);
 END IF;
 IF emp.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 SELECT coalesce(max(revision),0) INTO rev FROM imbalance.m06_feedback_events WHERE run_id=rid AND ordinal=n;
 IF rev IS DISTINCT FROM (b->>'expectedRevision')::numeric::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 -- Bound ordinary revisions while reserving up to one first dispute per
 -- reviewed deliverable after ordinary capacity (192 events, 64 deliverables).
 IF (SELECT count(*) FROM imbalance.m06_feedback_events WHERE organization_id=o AND employment_id=e)>=256 OR rev>=1000 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF rev=0 AND b->>'decision'='disputed' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF rev=0 AND (SELECT count(DISTINCT (run_id,ordinal)) FROM imbalance.m06_feedback_events WHERE organization_id=o AND employment_id=e)>=64 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m06_feedback_events WHERE organization_id=o AND employment_id=e)>=192 AND (b->>'decision'<>'disputed' OR EXISTS(SELECT 1 FROM imbalance.m06_feedback_events WHERE run_id=rid AND ordinal=n AND decision='disputed')) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.m06_feedback_events WHERE run_id=rid AND ordinal=n AND revision=rev AND decision=b->>'decision') THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m06_feedback_events(organization_id,employment_id,run_id,ordinal,evidence_digest,revision,decision,actor_id,request_id)
 VALUES(o,e,rid,n,d.digest,rev+1,b->>'decision',a,k) RETURNING * INTO x;
 PERFORM imbalance.audit(a,o,NULL,'m06.feedback.'||x.decision,x.id);
 RETURN imbalance.m06_feedback_json(x);
END $$;
CREATE FUNCTION imbalance.m06_feedback_list(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e);
 RETURN QUERY SELECT imbalance.m06_feedback_json(x) FROM imbalance.m06_feedback_events x WHERE organization_id=o AND employment_id=e ORDER BY x.created_at DESC,x.id LIMIT 256;
END $$;
CREATE FUNCTION imbalance.m06_upgrade(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE emp imbalance.employments%ROWTYPE; p uuid;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);
 IF k IS NULL OR NOT imbalance.m05_exact(b,ARRAY['candidate','certificateId','expectedPinId','expectedEmploymentRevision']) OR NOT imbalance.m06_candidate_valid(b->'candidate')
 OR NOT imbalance.m06_uuid(b->'certificateId') OR NOT imbalance.m06_uuid(b->'expectedPinId') OR NOT imbalance.m05_int(b->'expectedEmploymentRevision',1,2147483647) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=o FOR SHARE;
 SELECT * INTO emp FROM imbalance.employments WHERE organization_id=o AND id=e FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF emp.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 SELECT pin_id INTO p FROM imbalance.m03_current_execution WHERE organization_id=o AND employment_id=e FOR SHARE;
 IF emp.revision IS DISTINCT FROM (b->>'expectedEmploymentRevision')::numeric::integer OR p IS DISTINCT FROM (b->>'expectedPinId')::uuid THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 -- No possible certificate in this build. Uniform rejection after scoped
 -- owner/lifecycle/revision checks, without looking up arbitrary candidate
 -- or certificate IDs (which could become a creator-private state oracle).
 RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001';
END $$;
DO $$DECLARE r record; BEGIN
 FOR r IN SELECT p.oid::regprocedure fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND p.proname LIKE 'm06_%' LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator',r.fn);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION imbalance.m06_request(uuid,uuid,jsonb),imbalance.m06_creator_profile(uuid),imbalance.m06_employer_profile(uuid,uuid),imbalance.m06_feedback(uuid,uuid,uuid,jsonb),imbalance.m06_feedback_list(uuid,uuid),imbalance.m06_upgrade(uuid,uuid,uuid,jsonb) TO imbalance_app;
GRANT EXECUTE ON FUNCTION imbalance.m06_record_fixture(uuid,jsonb) TO imbalance_evaluator;
