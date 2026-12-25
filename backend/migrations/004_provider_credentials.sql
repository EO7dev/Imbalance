-- M02 creator-owned BYOK. No secret bytes or plaintext in metadata/audit.
SET LOCAL search_path TO pg_catalog,imbalance;
CREATE TABLE imbalance.provider_connections(
 id uuid PRIMARY KEY, creator_id uuid NOT NULL REFERENCES imbalance.users(id),
 request_id uuid NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
 provider text NOT NULL DEFAULT 'openrouter' CHECK(provider='openrouter'),
 model text NOT NULL CHECK(length(model) BETWEEN 3 AND 200 AND model ~ '^[a-zA-Z0-9][a-zA-Z0-9._-]*/[a-zA-Z0-9][a-zA-Z0-9._:-]*$'),
 endpoint text NOT NULL CHECK(length(endpoint) BETWEEN 2 AND 128 AND endpoint ~ '^[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)?$'),
 revision integer NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 2147483646),
 state text NOT NULL DEFAULT 'unverified' CHECK(state IN ('unverified','ready','revoked','invalid','unavailable')),
 validated_at timestamptz, last_failure text CHECK(last_failure IN ('invalid_credential','incompatible_model','rate_limited','budget_exhausted','provider_unavailable','provider_denied','timeout','invalid_response','route_mismatch','stale','probe_unknown')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(id,creator_id),UNIQUE(creator_id,request_id),
 CHECK((state='ready')=(validated_at IS NOT NULL)), CHECK(state<>'ready' OR last_failure IS NULL)
);
CREATE TABLE imbalance.provider_secrets(
 credential_id uuid PRIMARY KEY,creator_id uuid NOT NULL,revision integer NOT NULL CHECK(revision>0),
 key_id text NOT NULL CHECK(key_id ~ '^[a-zA-Z0-9_-]{1,40}$'),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{16}$'),
 ciphertext text NOT NULL CHECK(length(ciphertext) BETWEEN 22 AND 684 AND ciphertext ~ '^[A-Za-z0-9_-]+$'),
 tag text NOT NULL CHECK(tag ~ '^[A-Za-z0-9_-]{22}$'),
 commitment text NOT NULL CHECK(commitment ~ '^[0-9a-f]{64}$'),
 FOREIGN KEY(credential_id,creator_id) REFERENCES imbalance.provider_connections(id,creator_id)
);
CREATE TABLE imbalance.provider_commands(
 creator_id uuid NOT NULL REFERENCES imbalance.users(id), request_id uuid NOT NULL,
 credential_id uuid NOT NULL, operation text NOT NULL CHECK(operation IN ('create','rotate','revoke')),
 revision integer NOT NULL, PRIMARY KEY(creator_id,request_id),
 FOREIGN KEY(credential_id,creator_id) REFERENCES imbalance.provider_connections(id,creator_id)
);
CREATE TABLE imbalance.provider_probes(
 creator_id uuid NOT NULL REFERENCES imbalance.users(id),request_id uuid NOT NULL,credential_id uuid NOT NULL,
 revision integer NOT NULL,started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 result text NOT NULL DEFAULT 'pending' CHECK(result IN ('pending','ready','invalid','unavailable','stale','unknown')),
 finished_at timestamptz,
 generation_ref text, prompt_tokens integer, completion_tokens integer,total_tokens integer,cost_usd numeric,
 CHECK((result IN ('ready','stale') AND generation_ref ~ '^gen-[A-Za-z0-9_-]{1,240}$'
    AND prompt_tokens BETWEEN 1 AND 10000000 AND completion_tokens BETWEEN 1 AND 64
    AND total_tokens=prompt_tokens+completion_tokens AND cost_usd BETWEEN 0 AND 0.01
    AND generation_ref IS NOT NULL AND prompt_tokens IS NOT NULL AND completion_tokens IS NOT NULL AND total_tokens IS NOT NULL AND cost_usd IS NOT NULL)
    OR (result<>'ready' AND generation_ref IS NULL AND prompt_tokens IS NULL AND completion_tokens IS NULL AND total_tokens IS NULL AND cost_usd IS NULL)),
 PRIMARY KEY(creator_id,request_id),FOREIGN KEY(credential_id,creator_id) REFERENCES imbalance.provider_connections(id,creator_id)
);
CREATE INDEX provider_probe_quota ON imbalance.provider_probes(creator_id,started_at);
ALTER TABLE imbalance.provider_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.provider_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.provider_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.provider_probes ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_owner ON imbalance.provider_connections FOR SELECT USING(creator_id=imbalance.actor_id());

-- Metadata via ordinary RLS read. Ciphertext via exact owner-only command or
-- probe; no table SELECT even for the backend role. The backend remains trusted
-- with locally authenticated actor context as in M01.
CREATE FUNCTION imbalance.m02_secret(p_id uuid) RETURNS TABLE(credential_id uuid,creator_id uuid,revision integer,key_id text,nonce text,ciphertext text,tag text,commitment text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
 SELECT s.credential_id,s.creator_id,s.revision,s.key_id,s.nonce,s.ciphertext,s.tag,s.commitment
 FROM imbalance.provider_secrets s JOIN imbalance.provider_connections c ON c.id=s.credential_id AND c.creator_id=s.creator_id AND c.revision=s.revision
 WHERE c.id=p_id AND c.creator_id=imbalance.actor_id() AND c.state<>'revoked'
$$;
CREATE FUNCTION imbalance.m02_create_provider(p_id uuid,p_name text,p_model text,p_endpoint text,p_key_id text,p_nonce text,p_ciphertext text,p_tag text,p_commitment text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.provider_connections%ROWTYPE; c imbalance.provider_commands%ROWTYPE;
BEGIN
 PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
 SELECT * INTO c FROM imbalance.provider_commands WHERE creator_id=a AND request_id=p_id;
 IF FOUND THEN
   IF c.operation<>'create' OR c.credential_id<>p_id THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
   SELECT * INTO r FROM imbalance.provider_connections WHERE id=p_id AND creator_id=a FOR UPDATE;
   IF r.name IS DISTINCT FROM p_name OR r.model IS DISTINCT FROM p_model OR r.endpoint IS DISTINCT FROM p_endpoint THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
   IF r.revision<>1 OR r.state='revoked' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
   IF NOT EXISTS(SELECT 1 FROM imbalance.provider_secrets WHERE credential_id=p_id AND commitment=p_commitment AND key_id=p_key_id) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
   RETURN p_id;
 END IF;
 IF (SELECT count(*) FROM imbalance.provider_connections WHERE creator_id=a AND state<>'revoked')>=20 OR (SELECT count(*) FROM imbalance.provider_connections WHERE creator_id=a)>=256 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.provider_connections(id,creator_id,request_id,name,model,endpoint) VALUES(p_id,a,p_id,p_name,p_model,p_endpoint);
 INSERT INTO imbalance.provider_secrets VALUES(p_id,a,1,p_key_id,p_nonce,p_ciphertext,p_tag,p_commitment);
 INSERT INTO imbalance.provider_commands VALUES(a,p_id,p_id,'create',1);
 PERFORM imbalance.audit(a,NULL,a,'provider.created',p_id);
 RETURN p_id;
END $$;
CREATE FUNCTION imbalance.m02_rotate_provider(p_id uuid,p_revision integer,p_request uuid,p_key_id text,p_nonce text,p_ciphertext text,p_tag text,p_commitment text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.provider_connections%ROWTYPE; c imbalance.provider_commands%ROWTYPE;
BEGIN
 PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
 SELECT * INTO r FROM imbalance.provider_connections WHERE id=p_id AND creator_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO c FROM imbalance.provider_commands WHERE creator_id=a AND request_id=p_request;
 IF FOUND THEN
   IF c.operation<>'rotate' OR c.credential_id<>p_id OR c.revision<>p_revision+1 THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
   IF r.revision<>c.revision OR r.state='revoked' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
   IF NOT EXISTS(SELECT 1 FROM imbalance.provider_secrets WHERE credential_id=p_id AND commitment=p_commitment AND key_id=p_key_id) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
   RETURN p_id;
 END IF;
 IF r.revision<>p_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF r.state='revoked' OR r.revision>=2147483646 THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.provider_commands WHERE creator_id=a AND operation='rotate')>=2048 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.provider_connections SET revision=revision+1,state='unverified',validated_at=NULL,last_failure=NULL WHERE id=p_id;
 UPDATE imbalance.provider_secrets SET revision=p_revision+1,key_id=p_key_id,nonce=p_nonce,ciphertext=p_ciphertext,tag=p_tag,commitment=p_commitment WHERE credential_id=p_id AND creator_id=a;
 IF NOT FOUND THEN RAISE EXCEPTION 'INTERNAL' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.provider_probes SET result='stale',finished_at=clock_timestamp() WHERE creator_id=a AND credential_id=p_id AND result='pending';
 INSERT INTO imbalance.provider_commands VALUES(a,p_request,p_id,'rotate',p_revision+1);
 PERFORM imbalance.audit(a,NULL,a,'provider.rotated',p_id);
 RETURN p_id;
END $$;
CREATE FUNCTION imbalance.m02_revoke_provider(p_id uuid,p_revision integer,p_request uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.provider_connections%ROWTYPE; c imbalance.provider_commands%ROWTYPE;
BEGIN
 PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
 SELECT * INTO r FROM imbalance.provider_connections WHERE id=p_id AND creator_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO c FROM imbalance.provider_commands WHERE creator_id=a AND request_id=p_request;
 IF FOUND THEN
   IF c.operation<>'revoke' OR c.credential_id<>p_id OR c.revision<>p_revision+1 THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
   IF r.revision<>c.revision OR r.state<>'revoked' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
   RETURN p_id;
 END IF;
 IF r.revision<>p_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF r.state='revoked' OR r.revision>=2147483646 THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.provider_connections SET revision=revision+1,state='revoked',validated_at=NULL,last_failure=NULL WHERE id=p_id;
 DELETE FROM imbalance.provider_secrets WHERE credential_id=p_id AND creator_id=a;
 UPDATE imbalance.provider_probes SET result='stale',finished_at=clock_timestamp() WHERE creator_id=a AND credential_id=p_id AND result='pending';
 INSERT INTO imbalance.provider_commands VALUES(a,p_request,p_id,'revoke',p_revision+1);
 PERFORM imbalance.audit(a,NULL,a,'provider.revoked',p_id);
 RETURN p_id;
END $$;
-- Reserve exactly one explicitly authorized probe. After a lost outcome no
-- automatic resend; a stale pending probe becomes unknown after two minutes.
CREATE FUNCTION imbalance.m02_begin_probe(p_id uuid,p_revision integer,p_request uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.provider_connections%ROWTYPE; p imbalance.provider_probes%ROWTYPE;
BEGIN
 PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
 SELECT * INTO r FROM imbalance.provider_connections WHERE id=p_id AND creator_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF r.revision<>p_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF r.state='revoked' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO p FROM imbalance.provider_probes WHERE creator_id=a AND request_id=p_request;
 IF FOUND THEN
   IF p.credential_id<>p_id OR p.revision<>p_revision THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
   IF p.result='pending' THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
   RETURN false;
 END IF;
 UPDATE imbalance.provider_probes SET result='unknown',finished_at=clock_timestamp() WHERE creator_id=a AND result='pending' AND started_at<clock_timestamp()-interval '2 minutes';
 IF EXISTS(SELECT 1 FROM imbalance.provider_probes WHERE creator_id=a AND result='pending') OR
    (SELECT count(*) FROM imbalance.provider_probes WHERE creator_id=a AND started_at>=clock_timestamp()-interval '1 day')>=5 OR (SELECT count(*) FROM imbalance.provider_probes WHERE creator_id=a)>=2048
 THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.provider_probes(creator_id,request_id,credential_id,revision) VALUES(a,p_request,p_id,p_revision);
 UPDATE imbalance.provider_connections SET state='unavailable',validated_at=NULL,last_failure='probe_unknown' WHERE id=p_id;
 PERFORM imbalance.audit(a,NULL,a,'provider.probe_reserved',p_id);
 RETURN true;
END $$;
CREATE FUNCTION imbalance.m02_probe_current(p_id uuid,p_revision integer,p_request uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
 SELECT EXISTS(SELECT 1 FROM imbalance.provider_probes p JOIN imbalance.provider_connections c ON c.id=p.credential_id AND c.creator_id=p.creator_id
 WHERE p.creator_id=imbalance.actor_id() AND p.credential_id=p_id AND p.revision=p_revision AND p.request_id=p_request AND p.result='pending' AND p.started_at>=clock_timestamp()-interval '2 minutes' AND c.revision=p_revision AND c.state<>'revoked')
$$;
CREATE FUNCTION imbalance.m02_finish_probe(p_id uuid,p_revision integer,p_request uuid,p_result text,p_failure text,p_evidence jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.provider_connections%ROWTYPE; p imbalance.provider_probes%ROWTYPE;
BEGIN
 SELECT * INTO r FROM imbalance.provider_connections WHERE id=p_id AND creator_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO p FROM imbalance.provider_probes WHERE creator_id=a AND request_id=p_request AND credential_id=p_id AND revision=p_revision FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF p_result IS NULL OR p_result NOT IN ('ready','invalid','unavailable') OR (p_result='ready' AND p_failure IS NOT NULL) OR (p_result<>'ready' AND (p_failure IS NULL OR p_failure NOT IN ('invalid_credential','incompatible_model','rate_limited','budget_exhausted','provider_unavailable','provider_denied','timeout','invalid_response','route_mismatch','stale','probe_unknown'))) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF p_result='ready' THEN
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence)<>'object' OR NOT (p_evidence ?& ARRAY['generationRef','promptTokens','completionTokens','totalTokens','costUsd']) OR p_evidence-ARRAY['generationRef','promptTokens','completionTokens','totalTokens','costUsd']<>'{}'::jsonb
   OR jsonb_typeof(p_evidence->'generationRef')<>'string' OR jsonb_typeof(p_evidence->'promptTokens')<>'number' OR jsonb_typeof(p_evidence->'completionTokens')<>'number' OR jsonb_typeof(p_evidence->'totalTokens')<>'number' OR jsonb_typeof(p_evidence->'costUsd')<>'number'
   OR p_evidence->>'generationRef' !~ '^gen-[A-Za-z0-9_-]{1,240}$'
   OR (p_evidence->>'promptTokens')::numeric<>trunc((p_evidence->>'promptTokens')::numeric)
   OR (p_evidence->>'completionTokens')::numeric<>trunc((p_evidence->>'completionTokens')::numeric)
   OR (p_evidence->>'totalTokens')::numeric<>trunc((p_evidence->>'totalTokens')::numeric)
   OR (p_evidence->>'promptTokens')::numeric NOT BETWEEN 1 AND 10000000
   OR (p_evidence->>'completionTokens')::numeric NOT BETWEEN 1 AND 64
   OR (p_evidence->>'totalTokens')::numeric<>(p_evidence->>'promptTokens')::numeric+(p_evidence->>'completionTokens')::numeric
   OR (p_evidence->>'costUsd')::numeric NOT BETWEEN 0 AND 0.01
   THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 ELSIF p_evidence IS NOT NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF r.revision<>p_revision OR r.state='revoked' OR p.result<>'pending' OR p.started_at<clock_timestamp()-interval '2 minutes' THEN
  -- Preserve known usage of a truly observed late successful old probe.
  -- Never update the current credential or revive its old readiness.
  IF p_result='ready' AND p.result IN ('pending','stale','unknown') AND p.generation_ref IS NULL THEN
   UPDATE imbalance.provider_probes SET result='stale',finished_at=clock_timestamp(),generation_ref=p_evidence->>'generationRef',
    prompt_tokens=(p_evidence->>'promptTokens')::int,completion_tokens=(p_evidence->>'completionTokens')::int,
    total_tokens=(p_evidence->>'totalTokens')::int,cost_usd=(p_evidence->>'costUsd')::numeric WHERE creator_id=a AND request_id=p_request;
  END IF;
  RETURN false;
 END IF;
 UPDATE imbalance.provider_connections SET state=p_result,validated_at=CASE WHEN p_result='ready' THEN clock_timestamp() ELSE NULL END,last_failure=p_failure WHERE id=p_id;
 UPDATE imbalance.provider_probes SET result=p_result,finished_at=clock_timestamp(),generation_ref=p_evidence->>'generationRef',prompt_tokens=(p_evidence->>'promptTokens')::int,completion_tokens=(p_evidence->>'completionTokens')::int,total_tokens=(p_evidence->>'totalTokens')::int,cost_usd=(p_evidence->>'costUsd')::numeric WHERE creator_id=a AND request_id=p_request;
 PERFORM imbalance.audit(a,NULL,a,'provider.probe_'||p_result,p_id);
 RETURN true;
END $$;
REVOKE ALL ON imbalance.provider_connections,imbalance.provider_secrets,imbalance.provider_commands,imbalance.provider_probes FROM PUBLIC;
REVOKE ALL ON FUNCTION imbalance.m02_secret(uuid),imbalance.m02_create_provider(uuid,text,text,text,text,text,text,text,text),imbalance.m02_rotate_provider(uuid,integer,uuid,text,text,text,text,text),imbalance.m02_revoke_provider(uuid,integer,uuid),imbalance.m02_begin_probe(uuid,integer,uuid),imbalance.m02_probe_current(uuid,integer,uuid),imbalance.m02_finish_probe(uuid,integer,uuid,text,text,jsonb) FROM PUBLIC;
GRANT SELECT ON imbalance.provider_connections TO imbalance_app;
GRANT EXECUTE ON FUNCTION imbalance.m02_secret(uuid),imbalance.m02_create_provider(uuid,text,text,text,text,text,text,text,text),imbalance.m02_rotate_provider(uuid,integer,uuid,text,text,text,text,text),imbalance.m02_revoke_provider(uuid,integer,uuid),imbalance.m02_begin_probe(uuid,integer,uuid),imbalance.m02_probe_current(uuid,integer,uuid),imbalance.m02_finish_probe(uuid,integer,uuid,text,text,jsonb) TO imbalance_app;
