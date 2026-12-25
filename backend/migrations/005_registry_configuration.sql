-- M02 control-plane configuration. Existing M01 employment and deployment identities
-- remain authoritative. Deployments remain draft/non-executable; a separately
-- pinned immutable configuration revision is not worker activation or certification.
SET LOCAL search_path TO pg_catalog, imbalance;

-- These are curated capability definitions, not executable tools. Employer grants
-- in M02 are scoped to the employment and never authorize a live external action.
CREATE FUNCTION imbalance.m02_tool_ids_valid(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF p_value IS NULL OR jsonb_typeof(p_value)<>'array' THEN RETURN false; END IF;
 IF jsonb_array_length(p_value)>6 THEN RETURN false; END IF;
 RETURN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_value) x
   WHERE jsonb_typeof(x)<>'string' OR x#>>'{}' NOT IN
     ('research.read','github.read','email.draft','email.send','calendar.read','calendar.write'))
   AND (SELECT count(DISTINCT x) FROM jsonb_array_elements(p_value) x)=jsonb_array_length(p_value);
END $$;
CREATE FUNCTION imbalance.m02_sorted_tools(p_value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(jsonb_agg(x ORDER BY x#>>'{}' COLLATE "C"),'[]'::jsonb) FROM jsonb_array_elements(p_value) x
$$;
CREATE FUNCTION imbalance.m02_text_valid(p_value jsonb,p_max integer) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE v text;
BEGIN
 IF p_value IS NULL OR jsonb_typeof(p_value)<>'string' THEN RETURN false; END IF;
 v:=p_value#>>'{}';
 RETURN length(v) BETWEEN 1 AND p_max AND v !~ '^[[:space:]]|[[:space:]]$'
  AND translate(v,E'\t\n\r','') !~ '[[:cntrl:]]';
END $$;
CREATE FUNCTION imbalance.m02_bounded_strings(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF p_value IS NULL OR jsonb_typeof(p_value)<>'array' THEN RETURN false; END IF;
 IF jsonb_array_length(p_value) NOT BETWEEN 1 AND 32 THEN RETURN false; END IF;
 RETURN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_value) x
   WHERE NOT imbalance.m02_text_valid(x,500));
END $$;
CREATE FUNCTION imbalance.m02_config_valid(p_config jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE limits jsonb; k text; n numeric;
BEGIN
 IF p_config IS NULL OR jsonb_typeof(p_config)<>'object' THEN RETURN false; END IF;
 IF octet_length(p_config::text)>32768 OR
    NOT (p_config ?& ARRAY['role','instructions','responsibilities','procedures','capabilities','limits'])
    OR p_config-ARRAY['role','instructions','responsibilities','procedures','capabilities','limits']<>'{}'::jsonb THEN RETURN false; END IF;
 IF NOT imbalance.m02_text_valid(p_config->'role',100) OR NOT imbalance.m02_text_valid(p_config->'instructions',10000)
    OR NOT imbalance.m02_bounded_strings(p_config->'responsibilities')
    OR NOT imbalance.m02_bounded_strings(p_config->'procedures')
    OR NOT imbalance.m02_tool_ids_valid(p_config->'capabilities') THEN RETURN false; END IF;
 limits:=p_config->'limits';
 IF jsonb_typeof(limits)<>'object' OR NOT (limits ?& ARRAY['maxTokens','maxToolCalls','maxSeconds','maxCostMicros'])
    OR limits-ARRAY['maxTokens','maxToolCalls','maxSeconds','maxCostMicros']<>'{}'::jsonb THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['maxTokens','maxToolCalls','maxSeconds','maxCostMicros'] LOOP
   IF jsonb_typeof(limits->k)<>'number' THEN RETURN false; END IF;
   n:=(limits->>k)::numeric;
   IF n<>trunc(n) OR
     NOT (CASE k WHEN 'maxTokens' THEN n BETWEEN 1 AND 100000
       WHEN 'maxToolCalls' THEN n BETWEEN 0 AND 100
       WHEN 'maxSeconds' THEN n BETWEEN 1 AND 3600
       WHEN 'maxCostMicros' THEN n BETWEEN 1 AND 100000000 ELSE false END) THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END $$;
CREATE FUNCTION imbalance.m02_canonical_config(p_config jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_set(jsonb_set(p_config,'{capabilities}',imbalance.m02_sorted_tools(p_config->'capabilities')),'{limits}',
  jsonb_build_object('maxTokens',(p_config->'limits'->>'maxTokens')::numeric::integer,
    'maxToolCalls',(p_config->'limits'->>'maxToolCalls')::numeric::integer,
    'maxSeconds',(p_config->'limits'->>'maxSeconds')::numeric::integer,
    'maxCostMicros',(p_config->'limits'->>'maxCostMicros')::numeric::integer))
$$;
-- A stable fingerprint of the exact canonical configuration and provider route,
-- no secret or employment state. Format version is explicit; any future format
-- requires a new contract and migration, not recomputation of old fingerprints.
CREATE FUNCTION imbalance.m02_fingerprint(p_agent uuid,p_credential uuid,p_provider text,p_model text,p_endpoint text,p_config jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,imbalance AS $$
 SELECT encode(sha256(convert_to(jsonb_build_object(
    'format','m02-config-v1','agentId',p_agent,'credentialId',p_credential,
    'provider',p_provider,'model',p_model,'endpoint',p_endpoint,'config',p_config)::text,'UTF8')),'hex')
$$;

CREATE TABLE imbalance.agent_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 agent_id uuid NOT NULL,
 creator_id uuid NOT NULL,
 credential_id uuid NOT NULL,
 provider text NOT NULL CHECK(provider='openrouter'),
 model text NOT NULL,
 endpoint text NOT NULL,
 config jsonb NOT NULL CHECK(imbalance.m02_config_valid(config)),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 request_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','published','revoked')),
 published_at timestamptz,
 revoked_at timestamptz,
 FOREIGN KEY(agent_id,creator_id) REFERENCES imbalance.agents(id,creator_id),
 FOREIGN KEY(credential_id,creator_id) REFERENCES imbalance.provider_connections(id,creator_id),
 UNIQUE(creator_id,request_id),
 UNIQUE(id,agent_id,fingerprint),
 CHECK(fingerprint=imbalance.m02_fingerprint(agent_id,credential_id,provider,model,endpoint,config)),
 CHECK(config::text=imbalance.m02_canonical_config(config)::text),
 CHECK((state='draft' AND published_at IS NULL AND revoked_at IS NULL)
    OR (state='published' AND published_at IS NOT NULL AND revoked_at IS NULL)
    OR (state='revoked' AND revoked_at IS NOT NULL)),
 CHECK(published_at IS NULL OR published_at>=created_at),
 CHECK(revoked_at IS NULL OR (revoked_at>=created_at AND (published_at IS NULL OR revoked_at>=published_at)))
);
CREATE INDEX agent_versions_agent ON imbalance.agent_versions(agent_id,id);
ALTER TABLE imbalance.agent_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY agent_versions_creator ON imbalance.agent_versions FOR SELECT USING(creator_id=imbalance.actor_id());

CREATE FUNCTION imbalance.m02_version_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF (to_jsonb(NEW)-ARRAY['state','published_at','revoked_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['state','published_at','revoked_at']) THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF NOT ((OLD.state='draft' AND NEW.state IN ('published','revoked'))
    OR (OLD.state='published' AND NEW.state='revoked' AND NEW.published_at IS NOT DISTINCT FROM OLD.published_at))
    THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER m02_version_immutable BEFORE UPDATE OR DELETE ON imbalance.agent_versions
FOR EACH ROW EXECUTE FUNCTION imbalance.m02_version_immutable();

-- Creator-side operations never query employers or employer grants.
CREATE FUNCTION imbalance.create_agent_version(p_agent uuid,p_credential uuid,p_config jsonb,p_request uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); pc imbalance.provider_connections%ROWTYPE; v imbalance.agent_versions%ROWTYPE;
BEGIN
 IF p_agent IS NULL OR p_credential IS NULL OR p_request IS NULL OR NOT imbalance.m02_config_valid(p_config)
  THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.agents WHERE id=p_agent AND creator_id=a)
  THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 p_config:=imbalance.m02_canonical_config(p_config);
 -- Serialize per-creator caps and exact request replay; compatible with FK
 -- key-share locks from employer-scoped transactional audit writes.
 PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
 SELECT * INTO v FROM imbalance.agent_versions WHERE creator_id=a AND request_id=p_request;
 IF FOUND THEN
  IF v.agent_id IS DISTINCT FROM p_agent OR v.credential_id IS DISTINCT FROM p_credential OR v.config IS DISTINCT FROM p_config
   THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN v.id;
 END IF;
 SELECT * INTO pc FROM imbalance.provider_connections WHERE id=p_credential AND creator_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF pc.state='revoked' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 -- Immutable history is retained rather than silently pruned. Explicit pilot
 -- limits bound storage and require an approved expansion before new writes.
 IF (SELECT count(*) FROM imbalance.agent_versions WHERE agent_id=p_agent)>=100
  OR (SELECT count(*) FROM imbalance.agent_versions WHERE creator_id=a)>=1000
  THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.agent_versions(agent_id,creator_id,credential_id,provider,model,endpoint,config,fingerprint,request_id)
 VALUES(p_agent,a,p_credential,pc.provider,pc.model,pc.endpoint,p_config,
   imbalance.m02_fingerprint(p_agent,p_credential,pc.provider,pc.model,pc.endpoint,p_config),p_request)
 ON CONFLICT(creator_id,request_id) DO NOTHING RETURNING * INTO v;
 IF FOUND THEN PERFORM imbalance.audit(a,NULL,a,'agent_version.created',v.id);
 ELSE
  SELECT * INTO v FROM imbalance.agent_versions WHERE creator_id=a AND request_id=p_request;
  IF v.agent_id IS DISTINCT FROM p_agent OR v.credential_id IS DISTINCT FROM p_credential OR v.config IS DISTINCT FROM p_config
   THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 END IF;
 RETURN v.id;
END $$;

-- Used only inside checked SECURITY DEFINER functions. Fresh probe evidence
-- is revision-specific; provider rotation must reset ready evidence in 004.
CREATE FUNCTION imbalance.m02_credential_matches(p_state text,p_validated_at timestamptz,p_provider text,p_model text,p_endpoint text,p_revision integer,p_version imbalance.agent_versions)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(p_state='ready' AND p_validated_at IS NOT NULL
  AND p_validated_at<=clock_timestamp() AND p_validated_at>clock_timestamp()-interval '15 minutes'
  AND p_provider=p_version.provider AND p_model=p_version.model AND p_endpoint=p_version.endpoint
  AND EXISTS(SELECT 1 FROM imbalance.provider_secrets s WHERE s.credential_id=p_version.credential_id
    AND s.creator_id=p_version.creator_id AND s.revision=p_revision),false)
$$;
CREATE FUNCTION imbalance.publish_agent_version(p_agent uuid,p_version uuid,p_fingerprint text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); v imbalance.agent_versions%ROWTYPE; pc imbalance.provider_connections%ROWTYPE;
BEGIN
 IF p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO v FROM imbalance.agent_versions WHERE id=p_version AND agent_id=p_agent AND creator_id=a;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 -- Lock provider first, then version. Never an inverse order relative to pinning.
 SELECT * INTO pc FROM imbalance.provider_connections WHERE id=v.credential_id AND creator_id=a FOR UPDATE;
 SELECT * INTO v FROM imbalance.agent_versions WHERE id=p_version AND agent_id=p_agent AND creator_id=a FOR UPDATE;
 IF v.fingerprint IS DISTINCT FROM p_fingerprint THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF v.state='revoked' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF NOT imbalance.m02_credential_matches(pc.state,pc.validated_at,pc.provider,pc.model,pc.endpoint,pc.revision,v)
  THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF v.state='published' THEN RETURN v.id; END IF;
 UPDATE imbalance.agent_versions SET state='published',published_at=clock_timestamp() WHERE id=v.id;
 PERFORM imbalance.audit(a,NULL,a,'agent_version.published_development',v.id);
 RETURN v.id;
END $$;
CREATE FUNCTION imbalance.revoke_agent_version(p_agent uuid,p_version uuid,p_fingerprint text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); v imbalance.agent_versions%ROWTYPE;
BEGIN
 IF p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO v FROM imbalance.agent_versions WHERE id=p_version AND agent_id=p_agent AND creator_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF v.fingerprint IS DISTINCT FROM p_fingerprint THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF v.state='revoked' THEN RETURN v.id; END IF;
 UPDATE imbalance.agent_versions SET state='revoked',revoked_at=clock_timestamp() WHERE id=v.id;
 PERFORM imbalance.audit(a,NULL,a,'agent_version.revoked',v.id);
 RETURN v.id;
END $$;

-- Composite references retain exact M01 scope across all M02 pin revisions.
ALTER TABLE imbalance.employments ADD CONSTRAINT m02_employment_agent_scope UNIQUE(id,organization_id,agent_id);
ALTER TABLE imbalance.deployments ADD CONSTRAINT m02_deployment_employment_scope UNIQUE(id,employment_id,organization_id);
CREATE TABLE imbalance.deployment_revisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 deployment_id uuid NOT NULL,
 employment_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 agent_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision BETWEEN 1 AND 256),
 employment_revision integer NOT NULL CHECK(employment_revision>0),
 version_id uuid NOT NULL,
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 credential_revision integer NOT NULL CHECK(credential_revision>0),
 credential_validated_at timestamptz NOT NULL,
 grants jsonb NOT NULL CHECK(imbalance.m02_tool_ids_valid(grants) AND grants=imbalance.m02_sorted_tools(grants)),
 configured_at timestamptz NOT NULL,
 FOREIGN KEY(deployment_id,employment_id,organization_id) REFERENCES imbalance.deployments(id,employment_id,organization_id),
 FOREIGN KEY(employment_id,organization_id,agent_id) REFERENCES imbalance.employments(id,organization_id,agent_id),
 FOREIGN KEY(version_id,agent_id,fingerprint) REFERENCES imbalance.agent_versions(id,agent_id,fingerprint),
 UNIQUE(id,deployment_id),
 UNIQUE(deployment_id,revision)
);
ALTER TABLE imbalance.deployment_revisions ENABLE ROW LEVEL SECURITY;
-- No direct runtime SELECT or DML for these historical records.
CREATE FUNCTION imbalance.m02_no_revision_changes() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001';
END $$;
CREATE TRIGGER m02_revision_immutable BEFORE UPDATE OR DELETE ON imbalance.deployment_revisions
FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
ALTER TABLE imbalance.deployments ADD COLUMN current_revision_id uuid,
 ADD CONSTRAINT m02_current_revision_scope FOREIGN KEY(current_revision_id,id) REFERENCES imbalance.deployment_revisions(id,deployment_id);

-- Owner-created, explicit approval; no executable action, no bearer secret.
-- Expiry and one-use consumption bind the exact current deployment/authority,
-- version, credential, and normalized grants. Old pins cannot silently revive.
CREATE TABLE imbalance.deployment_intents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL,
 employment_id uuid NOT NULL,
 deployment_id uuid NOT NULL,
 agent_id uuid NOT NULL,
 owner_id uuid NOT NULL REFERENCES imbalance.users(id),
 version_id uuid NOT NULL,
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 employment_revision integer NOT NULL CHECK(employment_revision>0),
 deployment_revision integer NOT NULL CHECK(deployment_revision BETWEEN 0 AND 255),
 credential_revision integer NOT NULL CHECK(credential_revision>0),
 credential_validated_at timestamptz NOT NULL,
 grants jsonb NOT NULL CHECK(imbalance.m02_tool_ids_valid(grants) AND grants=imbalance.m02_sorted_tools(grants)),
 request_id uuid NOT NULL,
 created_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK(expires_at>created_at),
 consumed_at timestamptz CHECK(consumed_at>=created_at AND consumed_at<expires_at),
 confirmation_request_id uuid,
 confirmed_revision_id uuid,
 FOREIGN KEY(employment_id,organization_id,agent_id) REFERENCES imbalance.employments(id,organization_id,agent_id),
 FOREIGN KEY(deployment_id,employment_id,organization_id) REFERENCES imbalance.deployments(id,employment_id,organization_id),
 FOREIGN KEY(version_id,agent_id,fingerprint) REFERENCES imbalance.agent_versions(id,agent_id,fingerprint),
 FOREIGN KEY(confirmed_revision_id,deployment_id) REFERENCES imbalance.deployment_revisions(id,deployment_id),
 UNIQUE(organization_id,request_id),
 UNIQUE(organization_id,confirmation_request_id),
 UNIQUE(confirmed_revision_id),
 CHECK((consumed_at IS NULL AND confirmation_request_id IS NULL AND confirmed_revision_id IS NULL)
   OR (consumed_at IS NOT NULL AND confirmation_request_id IS NOT NULL AND confirmed_revision_id IS NOT NULL))
);
CREATE INDEX deployment_intents_owner_time ON imbalance.deployment_intents(organization_id,created_at);
ALTER TABLE imbalance.deployment_intents ENABLE ROW LEVEL SECURITY;

-- Private helper; callers establish same lock order across every protected
-- change: organization -> employment -> existing deployment -> provider -> version.
CREATE FUNCTION imbalance.m02_lock_binding(p_org uuid,p_employment uuid,p_version uuid,p_employment_revision integer,p_deployment_revision integer,p_grants jsonb)
RETURNS TABLE(deployment_id uuid,agent_id uuid,fingerprint text,credential_id uuid,creator_id uuid,
 credential_revision integer,credential_validated_at timestamptz,model text,endpoint text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE e imbalance.employments%ROWTYPE; d imbalance.deployments%ROWTYPE; v imbalance.agent_versions%ROWTYPE;
 pc imbalance.provider_connections%ROWTYPE; rev integer:=0;
BEGIN
 PERFORM imbalance.require_owner(p_org);
 IF p_employment_revision IS NULL OR p_employment_revision<=0 OR p_deployment_revision IS NULL
   OR p_deployment_revision NOT BETWEEN 0 AND 2147483646 OR NOT imbalance.m02_tool_ids_valid(p_grants)
   THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO e FROM imbalance.employments WHERE id=p_employment AND organization_id=p_org FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF e.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF p_employment_revision IS DISTINCT FROM e.revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO d FROM imbalance.deployments WHERE imbalance.deployments.employment_id=e.id AND organization_id=p_org FOR UPDATE;
 IF NOT FOUND OR d.state<>'draft' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF d.current_revision_id IS NOT NULL THEN
  SELECT r.revision INTO rev FROM imbalance.deployment_revisions r WHERE r.id=d.current_revision_id AND r.deployment_id=d.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'INTERNAL' USING ERRCODE='P0001'; END IF;
 END IF;
 IF rev IS DISTINCT FROM p_deployment_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 -- Only published versions of the exact hired identity can be reviewed/pinned.
 -- An unknown, foreign or unpublished version is not a private existence oracle.
 SELECT * INTO v FROM imbalance.agent_versions x WHERE x.id=p_version AND x.agent_id=e.agent_id AND x.state='published';
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO pc FROM imbalance.provider_connections x WHERE x.id=v.credential_id AND x.creator_id=v.creator_id FOR UPDATE;
 SELECT * INTO v FROM imbalance.agent_versions x WHERE x.id=p_version AND x.agent_id=e.agent_id AND x.state='published' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF NOT imbalance.m02_credential_matches(pc.state,pc.validated_at,pc.provider,pc.model,pc.endpoint,pc.revision,v)
   THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF NOT (v.config->'capabilities' @> p_grants) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 RETURN QUERY SELECT d.id,e.agent_id,v.fingerprint,pc.id,pc.creator_id,pc.revision,pc.validated_at,pc.model,pc.endpoint;
END $$;

CREATE FUNCTION imbalance.prepare_deployment(p_org uuid,p_employment uuid,p_version uuid,p_employment_revision integer,
 p_deployment_revision integer,p_grants jsonb,p_request uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); binding record; i imbalance.deployment_intents%ROWTYPE; t timestamptz;
BEGIN
 IF p_request IS NULL OR p_version IS NULL OR p_employment IS NULL OR p_employment_revision IS NULL
   OR p_employment_revision<=0 OR p_deployment_revision IS NULL OR p_deployment_revision NOT BETWEEN 0 AND 2147483645
   OR NOT imbalance.m02_tool_ids_valid(p_grants) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 p_grants:=imbalance.m02_sorted_tools(p_grants);
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO i FROM imbalance.deployment_intents x WHERE x.organization_id=p_org AND x.request_id=p_request AND x.owner_id=a;
 IF FOUND THEN
  IF i.employment_id IS DISTINCT FROM p_employment OR i.version_id IS DISTINCT FROM p_version
    OR i.employment_revision IS DISTINCT FROM p_employment_revision OR i.deployment_revision IS DISTINCT FROM p_deployment_revision
    OR i.grants IS DISTINCT FROM p_grants THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  -- Return the same approval record, not a fresh expiry or side effect. Any old
  -- approval is still checked against current live state on confirmation.
  RETURN i.id;
 END IF;
 IF p_deployment_revision>=256 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 SELECT * INTO binding FROM imbalance.m02_lock_binding(p_org,p_employment,p_version,p_employment_revision,p_deployment_revision,p_grants);
 t:=clock_timestamp();
 IF (SELECT count(*) FROM imbalance.deployment_intents x WHERE x.organization_id=p_org AND x.created_at>t-interval '1 day')>=64
  OR (SELECT count(*) FROM imbalance.deployment_intents x WHERE x.organization_id=p_org)>=2048
  THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.deployment_intents(organization_id,employment_id,deployment_id,agent_id,owner_id,version_id,fingerprint,
  employment_revision,deployment_revision,credential_revision,credential_validated_at,grants,request_id,created_at,expires_at)
 VALUES(p_org,p_employment,binding.deployment_id,binding.agent_id,a,p_version,binding.fingerprint,
  p_employment_revision,p_deployment_revision,binding.credential_revision,binding.credential_validated_at,p_grants,p_request,t,t+interval '5 minutes')
 RETURNING * INTO i;
 PERFORM imbalance.audit(a,p_org,NULL,'deployment.intent_created',i.id);
 RETURN i.id;
END $$;

CREATE FUNCTION imbalance.get_deployment_intent(p_org uuid,p_employment uuid,p_intent uuid)
RETURNS TABLE(id uuid,version_id uuid,fingerprint text,employment_revision integer,deployment_revision integer,
 grants jsonb,expires_at timestamptz,consumed_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org);
BEGIN
 RETURN QUERY SELECT i.id,i.version_id,i.fingerprint,i.employment_revision,i.deployment_revision,i.grants,i.expires_at,i.consumed_at
  FROM imbalance.deployment_intents i WHERE i.id=p_intent AND i.organization_id=p_org AND i.employment_id=p_employment AND i.owner_id=a;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
END $$;

-- Internal backend use only. The owner must hold a live exact approval; this
-- can return an encrypted envelope for a fresh non-generation key metadata
-- check, never plaintext. API must never return these internal fields.
CREATE FUNCTION imbalance.activation_preflight(p_org uuid,p_employment uuid,p_intent uuid)
RETURNS TABLE(credential_id uuid,creator_id uuid,credential_revision integer,model text,endpoint text,
 key_id text,nonce text,ciphertext text,tag text,commitment text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); i imbalance.deployment_intents%ROWTYPE; binding record;
BEGIN
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO i FROM imbalance.deployment_intents x WHERE x.id=p_intent AND x.organization_id=p_org
  AND x.employment_id=p_employment AND x.owner_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF i.consumed_at IS NOT NULL OR i.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO binding FROM imbalance.m02_lock_binding(p_org,p_employment,i.version_id,i.employment_revision,i.deployment_revision,i.grants);
 IF binding.deployment_id IS DISTINCT FROM i.deployment_id OR binding.fingerprint IS DISTINCT FROM i.fingerprint
   OR binding.credential_revision IS DISTINCT FROM i.credential_revision OR binding.credential_validated_at IS DISTINCT FROM i.credential_validated_at THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF i.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN QUERY SELECT binding.credential_id,binding.creator_id,binding.credential_revision,binding.model,binding.endpoint,
  s.key_id,s.nonce,s.ciphertext,s.tag,s.commitment
  FROM imbalance.provider_secrets s WHERE s.credential_id=binding.credential_id AND s.creator_id=binding.creator_id AND s.revision=binding.credential_revision;
 IF NOT FOUND THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
END $$;

-- A failed live key check can only invalidate current proof; never mark a
-- credential ready, reveal the employer to the creator, or revive stale proof.
CREATE FUNCTION imbalance.activation_report_failure(p_org uuid,p_employment uuid,p_intent uuid,p_credential_revision integer,p_failure text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); i imbalance.deployment_intents%ROWTYPE; binding record;
BEGIN
 IF p_credential_revision IS NULL OR p_credential_revision<=0 OR p_failure IS NULL OR p_failure NOT IN
  ('invalid_credential','incompatible_model','rate_limited','budget_exhausted','provider_unavailable','provider_denied','timeout','invalid_response','route_mismatch','stale','probe_unknown')
  THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO i FROM imbalance.deployment_intents x WHERE x.id=p_intent AND x.organization_id=p_org
   AND x.employment_id=p_employment AND x.owner_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF i.consumed_at IS NOT NULL OR i.expires_at<=clock_timestamp() THEN RETURN false; END IF;
 IF i.credential_revision IS DISTINCT FROM p_credential_revision THEN RETURN false; END IF;
 SELECT * INTO binding FROM imbalance.m02_lock_binding(p_org,p_employment,i.version_id,i.employment_revision,i.deployment_revision,i.grants);
 IF i.expires_at<=clock_timestamp() OR binding.credential_revision IS DISTINCT FROM i.credential_revision
  OR binding.credential_validated_at IS DISTINCT FROM i.credential_validated_at OR binding.fingerprint IS DISTINCT FROM i.fingerprint
  OR binding.deployment_id IS DISTINCT FROM i.deployment_id THEN RETURN false; END IF;
 UPDATE imbalance.provider_connections SET state=CASE WHEN p_failure='invalid_credential' THEN 'invalid' ELSE 'unavailable' END,
  validated_at=NULL,last_failure=p_failure WHERE id=binding.credential_id AND creator_id=binding.creator_id AND revision=binding.credential_revision;
 IF NOT FOUND THEN RETURN false; END IF;
 -- Creator sees their credential's state only; the employer's identity does
 -- not enter creator-scoped audit events. Actual employer action is audited
 -- in the employer's organization, with no private provider identifier.
 PERFORM imbalance.audit(a,p_org,NULL,'deployment.provider_check_failed',i.id);
 RETURN true;
END $$;

CREATE FUNCTION imbalance.confirm_deployment(p_org uuid,p_employment uuid,p_intent uuid,p_credential_revision integer,p_request uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); i imbalance.deployment_intents%ROWTYPE; binding record; r uuid; t timestamptz;
BEGIN
 IF p_request IS NULL OR p_credential_revision IS NULL OR p_credential_revision<=0 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO i FROM imbalance.deployment_intents x WHERE x.id=p_intent AND x.organization_id=p_org
   AND x.employment_id=p_employment AND x.owner_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.deployment_intents x WHERE x.organization_id=p_org AND x.confirmation_request_id=p_request AND x.id<>i.id)
   THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 IF i.credential_revision IS DISTINCT FROM p_credential_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF i.consumed_at IS NOT NULL THEN
  IF i.confirmation_request_id IS DISTINCT FROM p_request THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
  SELECT * INTO binding FROM imbalance.m02_lock_binding(p_org,p_employment,i.version_id,i.employment_revision,i.deployment_revision+1,i.grants);
  IF binding.credential_revision IS DISTINCT FROM i.credential_revision OR binding.credential_validated_at IS DISTINCT FROM i.credential_validated_at OR binding.fingerprint IS DISTINCT FROM i.fingerprint
     OR NOT EXISTS(SELECT 1 FROM imbalance.deployments d WHERE d.id=i.deployment_id AND d.current_revision_id=i.confirmed_revision_id)
    THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
  RETURN i.confirmed_revision_id;
 END IF;
 IF i.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO binding FROM imbalance.m02_lock_binding(p_org,p_employment,i.version_id,i.employment_revision,i.deployment_revision,i.grants);
 t:=clock_timestamp();
 IF i.expires_at<=t THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 IF binding.deployment_id IS DISTINCT FROM i.deployment_id OR binding.fingerprint IS DISTINCT FROM i.fingerprint
  OR binding.credential_revision IS DISTINCT FROM i.credential_revision OR binding.credential_validated_at IS DISTINCT FROM i.credential_validated_at THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.deployment_revisions(deployment_id,employment_id,organization_id,agent_id,revision,employment_revision,
   version_id,fingerprint,credential_revision,credential_validated_at,grants,configured_at)
 VALUES(i.deployment_id,p_employment,p_org,i.agent_id,i.deployment_revision+1,i.employment_revision,i.version_id,
   i.fingerprint,i.credential_revision,i.credential_validated_at,i.grants,t) RETURNING id INTO r;
 UPDATE imbalance.deployments SET current_revision_id=r WHERE id=i.deployment_id AND organization_id=p_org;
 UPDATE imbalance.deployment_intents SET consumed_at=t,confirmation_request_id=p_request,confirmed_revision_id=r WHERE id=i.id;
 PERFORM imbalance.audit(a,p_org,NULL,'deployment.configured_development',r);
 RETURN r;
END $$;

-- Pure authenticated projections expose only sanctioned metadata. Employers
-- cannot see instructions, procedures, credentials, models or private versions.
CREATE FUNCTION imbalance.list_employment_versions(p_org uuid,p_employment uuid,p_after uuid)
RETURNS TABLE(id uuid,fingerprint text,role text,capabilities jsonb,limits jsonb,created_at timestamptz,published_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE e imbalance.employments%ROWTYPE;
BEGIN
 PERFORM imbalance.require_owner(p_org);
 SELECT * INTO e FROM imbalance.employments WHERE imbalance.employments.id=p_employment AND organization_id=p_org AND status='active';
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN QUERY SELECT v.id,v.fingerprint,v.config->>'role',v.config->'capabilities',v.config->'limits',v.created_at,v.published_at
  FROM imbalance.agent_versions v WHERE v.agent_id=e.agent_id AND v.state='published' AND (p_after IS NULL OR v.id>p_after)
  ORDER BY v.id LIMIT 51;
END $$;
CREATE FUNCTION imbalance.get_deployment(p_org uuid,p_employment uuid)
RETURNS TABLE(deployment_id uuid,employment_id uuid,organization_id uuid,version_id uuid,fingerprint text,revision integer,
 employment_revision integer,status text,grants jsonb,configured_at timestamptz,executable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM imbalance.require_actor();
 IF NOT imbalance.is_member(p_org) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN QUERY SELECT d.id,e.id,e.organization_id,r.version_id,r.fingerprint,coalesce(r.revision,0),e.revision,
  CASE WHEN e.status='terminated' THEN 'terminated'
   WHEN e.status='suspended' THEN 'suspended'
   WHEN r.id IS NULL THEN 'draft'
   WHEN e.revision<>r.employment_revision OR v.state<>'published' OR pc.revision IS DISTINCT FROM r.credential_revision OR pc.validated_at IS DISTINCT FROM r.credential_validated_at
      OR NOT imbalance.m02_credential_matches(pc.state,pc.validated_at,pc.provider,pc.model,pc.endpoint,pc.revision,v) THEN 'stale'
   ELSE 'configured' END,
  coalesce(r.grants,'[]'::jsonb),r.configured_at,false
 FROM imbalance.employments e JOIN imbalance.deployments d ON d.employment_id=e.id AND d.organization_id=e.organization_id
 LEFT JOIN imbalance.deployment_revisions r ON r.id=d.current_revision_id AND r.deployment_id=d.id
 LEFT JOIN imbalance.agent_versions v ON v.id=r.version_id AND v.agent_id=e.agent_id AND v.fingerprint=r.fingerprint
 LEFT JOIN imbalance.provider_connections pc ON pc.id=v.credential_id AND pc.creator_id=v.creator_id
 WHERE e.id=p_employment AND e.organization_id=p_org;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
END $$;
CREATE FUNCTION imbalance.list_m02_tools()
RETURNS TABLE(id text,version integer,risk text,requires_approval boolean,executable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM imbalance.require_actor();
 RETURN QUERY VALUES
 ('research.read',1,'read',false,false),('github.read',1,'read',false,false),
 ('email.draft',1,'draft',false,false),('email.send',1,'write',true,false),
 ('calendar.read',1,'read',false,false),('calendar.write',1,'write',true,false);
END $$;

-- Deny all new objects by default. No raw table DML nor direct intent/revision
-- reads. Startup checks must explicitly list exactly these executable functions.
REVOKE ALL ON imbalance.agent_versions,imbalance.deployment_revisions,imbalance.deployment_intents FROM PUBLIC,imbalance_app;
GRANT SELECT ON imbalance.agent_versions TO imbalance_app;
REVOKE ALL ON FUNCTION imbalance.m02_tool_ids_valid(jsonb),imbalance.m02_sorted_tools(jsonb),imbalance.m02_text_valid(jsonb,integer),imbalance.m02_bounded_strings(jsonb),
 imbalance.m02_config_valid(jsonb),imbalance.m02_canonical_config(jsonb),imbalance.m02_fingerprint(uuid,uuid,text,text,text,jsonb),
 imbalance.m02_version_immutable(),imbalance.m02_no_revision_changes(),
 imbalance.m02_credential_matches(text,timestamptz,text,text,text,integer,imbalance.agent_versions),
 imbalance.m02_lock_binding(uuid,uuid,uuid,integer,integer,jsonb),
 imbalance.create_agent_version(uuid,uuid,jsonb,uuid),imbalance.publish_agent_version(uuid,uuid,text),
 imbalance.revoke_agent_version(uuid,uuid,text),imbalance.prepare_deployment(uuid,uuid,uuid,integer,integer,jsonb,uuid),
 imbalance.get_deployment_intent(uuid,uuid,uuid),imbalance.activation_preflight(uuid,uuid,uuid),
 imbalance.activation_report_failure(uuid,uuid,uuid,integer,text),imbalance.confirm_deployment(uuid,uuid,uuid,integer,uuid),imbalance.list_employment_versions(uuid,uuid,uuid),
 imbalance.get_deployment(uuid,uuid),imbalance.list_m02_tools() FROM PUBLIC,imbalance_app;
GRANT EXECUTE ON FUNCTION imbalance.create_agent_version(uuid,uuid,jsonb,uuid),imbalance.publish_agent_version(uuid,uuid,text),
 imbalance.revoke_agent_version(uuid,uuid,text),imbalance.prepare_deployment(uuid,uuid,uuid,integer,integer,jsonb,uuid),
 imbalance.get_deployment_intent(uuid,uuid,uuid),imbalance.activation_preflight(uuid,uuid,uuid),
 imbalance.activation_report_failure(uuid,uuid,uuid,integer,text),imbalance.confirm_deployment(uuid,uuid,uuid,integer,uuid),imbalance.list_employment_versions(uuid,uuid,uuid),
 imbalance.get_deployment(uuid,uuid),imbalance.list_m02_tools() TO imbalance_app;
