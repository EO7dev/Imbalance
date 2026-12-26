-- M05: private memory revisions, quarantined lessons and consent-bound portable
-- snapshots. App/worker never receive table privileges; functions check role
-- scope and the worker's existing M03 run fence. Data stays in this database.
SET LOCAL search_path=pg_catalog,imbalance;
CREATE FUNCTION imbalance.m05_digest(v jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT encode(sha256(convert_to(v::text,'UTF8')),'hex')
$$;
CREATE FUNCTION imbalance.m05_exact(v jsonb,keys text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT CASE WHEN jsonb_typeof(v)='object' THEN coalesce(v ?& keys AND v-keys='{}'::jsonb,false) ELSE false END
$$;
CREATE FUNCTION imbalance.m05_text(v jsonb,n integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(jsonb_typeof(v)='string' AND octet_length(v#>>'{}') BETWEEN 1 AND n
 AND v#>>'{}' !~ '[[:cntrl:]]'
 AND v#>>'{}' !~ U&'[\007F-\009F\00AD\0600-\0605\061C\06DD\070F\0890-\0891\08E2\180E\200B-\200F\202A-\202E\2060-\2064\2066-\206F\FEFF\FFF9-\FFFB\+0110BD\+0110CD\+013430-\+01343F\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0001\+0E0020-\+0E007F]',false)
$$;
CREATE FUNCTION imbalance.m05_tag(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(jsonb_typeof(v)='string' AND v#>>'{}' ~ '^[a-z][a-z0-9-]{0,39}$',false)
$$;
CREATE FUNCTION imbalance.m05_tags(v jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 RETURN jsonb_array_length(v)<=8 AND (SELECT count(DISTINCT x)=jsonb_array_length(v) AND coalesce(bool_and(imbalance.m05_tag(x)),true) FROM jsonb_array_elements(v) x);
END $$;
CREATE FUNCTION imbalance.m05_int(v jsonb,lo bigint,hi bigint) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE x numeric; BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'number' THEN RETURN false; END IF;
 x:=(v#>>'{}')::numeric; RETURN x=trunc(x) AND x BETWEEN lo AND hi;
END $$;
CREATE FUNCTION imbalance.m05_uuid(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(jsonb_typeof(v)='string' AND v#>>'{}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
$$;
CREATE FUNCTION imbalance.m05_expiry(v jsonb) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE x timestamptz;
BEGIN
 IF v='null'::jsonb THEN RETURN NULL; END IF;
 IF jsonb_typeof(v) IS DISTINCT FROM 'string' OR v#>>'{}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,9})?(Z|[+-]([0-9]{2}):[0-5][0-9])$' THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 BEGIN x:=(v#>>'{}')::timestamptz; EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_parameter_value OR invalid_time_zone_displacement_value THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END;
 IF NOT isfinite(x) OR extract(year FROM x AT TIME ZONE 'UTC') NOT BETWEEN 1 AND 9999 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF; RETURN x;
END $$;
CREATE FUNCTION imbalance.m05_time(v timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT to_char(v AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;
CREATE FUNCTION imbalance.m05_strings(v jsonb,lo integer,hi integer,n integer) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
BEGIN IF jsonb_typeof(v) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 RETURN jsonb_array_length(v) BETWEEN lo AND hi AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v) x WHERE NOT imbalance.m05_text(x,n)); END $$;
CREATE FUNCTION imbalance.m05_context(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(jsonb_typeof(v)='string' AND v#>>'{}' IN('research','software','communication','planning','data','general'),false)
$$;
CREATE FUNCTION imbalance.m05_portable(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(v,ARRAY['technique','context']) AND jsonb_typeof(v->'technique')='string'
 AND v->>'technique' IN('verify-source','reproduce-failure','check-current-authority','report-uncertainty','check-acceptance-criteria','compare-before-after','validate-input','deduplicate-effects')
 AND imbalance.m05_context(v->'context'),false)
$$;
CREATE FUNCTION imbalance.m05_lesson_valid(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(v,ARRAY['topic','applicability','procedure','exceptions','confidence','expiresAt'])
 AND imbalance.m05_tag(v->'topic') AND imbalance.m05_tags(v->'applicability') AND imbalance.m05_strings(v->'procedure',1,4,512)
 AND imbalance.m05_strings(v->'exceptions',0,4,256) AND imbalance.m05_int(v->'confidence',0,100)
 AND jsonb_typeof(v->'expiresAt') IN('null','string'),false)
$$;

CREATE TABLE imbalance.m05_memory(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL REFERENCES imbalance.organizations(id),employment_id uuid,
 key text NOT NULL,kind text NOT NULL CHECK(kind IN('fact','decision','commitment')),body text NOT NULL CHECK(imbalance.m05_text(to_jsonb(body),1024)),
 tags jsonb NOT NULL CHECK(imbalance.m05_tags(tags)),expires_at timestamptz,revision integer NOT NULL CHECK(revision BETWEEN 1 AND 2147483646),
 revoked boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id),
 UNIQUE NULLS NOT DISTINCT(organization_id,employment_id,key,revision),CHECK(imbalance.m05_tag(to_jsonb(key)))
);
CREATE INDEX m05_memory_scope ON imbalance.m05_memory(organization_id,employment_id,key,revision DESC);
CREATE TABLE imbalance.m05_lessons(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,employment_id uuid NOT NULL,
 source_run_id uuid NOT NULL REFERENCES imbalance.m03_runs(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 512),
 evidence_ordinal integer NOT NULL CHECK(evidence_ordinal BETWEEN 1 AND 512),evidence_digest text NOT NULL CHECK(evidence_digest~'^[0-9a-f]{64}$'),
 content jsonb NOT NULL CHECK(imbalance.m05_lesson_valid(content)),expires_at timestamptz,
 supersedes uuid REFERENCES imbalance.m05_lessons(id),state text NOT NULL DEFAULT 'quarantined' CHECK(state IN('quarantined','validated','rejected','superseded','revoked')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 2147483646),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id),
 FOREIGN KEY(source_run_id,evidence_ordinal) REFERENCES imbalance.m03_deliverables(run_id,ordinal),
 UNIQUE(source_run_id,ordinal)
);
CREATE INDEX m05_lessons_scope ON imbalance.m05_lessons(organization_id,employment_id);
CREATE INDEX m05_runs_scope_lookup ON imbalance.m03_runs(organization_id,employment_id,id);
CREATE TABLE imbalance.m05_lesson_reviews(
 lesson_id uuid NOT NULL REFERENCES imbalance.m05_lessons(id),revision integer NOT NULL,reviewer_id uuid NOT NULL REFERENCES imbalance.users(id),
 state text NOT NULL CHECK(state IN('validated','rejected','superseded','revoked')),feedback text NOT NULL CHECK(imbalance.m05_text(to_jsonb(feedback),512)),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(lesson_id,revision)
);
CREATE TABLE imbalance.m05_transfers(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agent_id uuid NOT NULL REFERENCES imbalance.agents(id),source_lesson_id uuid NOT NULL REFERENCES imbalance.m05_lessons(id),
 source_revision integer NOT NULL,consenter_id uuid NOT NULL REFERENCES imbalance.users(id),reviewer_id uuid REFERENCES imbalance.users(id),
 content jsonb NOT NULL CHECK(imbalance.m05_portable(content)),digest text NOT NULL CHECK(digest~'^[0-9a-f]{64}$'),
 state text NOT NULL DEFAULT 'consented' CHECK(state IN('consented','approved','rejected','revoked')),revision integer NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 2147483646),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(source_lesson_id,content),
 CHECK(reviewer_id IS NULL OR reviewer_id<>consenter_id)
);
CREATE INDEX m05_transfers_agent ON imbalance.m05_transfers(agent_id);
CREATE TABLE imbalance.m05_snapshots(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),agent_id uuid NOT NULL REFERENCES imbalance.agents(id),digest text NOT NULL CHECK(digest~'^[0-9a-f]{64}$'),
 transfer_ids uuid[] NOT NULL CHECK(cardinality(transfer_ids)<=64),previous_id uuid REFERENCES imbalance.m05_snapshots(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX m05_snapshots_agent ON imbalance.m05_snapshots(agent_id);
CREATE TABLE imbalance.m05_adoptions(
 pin_id uuid NOT NULL REFERENCES imbalance.m03_execution_pins(id),revision integer NOT NULL CHECK(revision BETWEEN 1 AND 2147483646),
 snapshot_id uuid REFERENCES imbalance.m05_snapshots(id),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(pin_id,revision)
);
CREATE TABLE imbalance.m05_run_pins(
 run_id uuid PRIMARY KEY REFERENCES imbalance.m03_runs(id),snapshot_id uuid REFERENCES imbalance.m05_snapshots(id),
 lesson_ids uuid[] NOT NULL CHECK(cardinality(lesson_ids)<=128)
);
CREATE TABLE imbalance.m05_retrievals(
 run_id uuid NOT NULL REFERENCES imbalance.m03_runs(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 512),
 request jsonb NOT NULL CHECK(octet_length(request::text)<=4096),reserved_bytes integer NOT NULL CHECK(reserved_bytes BETWEEN 256 AND 8192),
 memory_ids uuid[] NOT NULL CHECK(cardinality(memory_ids)<=256),lesson_ids uuid[] NOT NULL CHECK(cardinality(lesson_ids)<=128),transfer_ids uuid[] NOT NULL CHECK(cardinality(transfer_ids)<=64),
 truncated boolean NOT NULL,PRIMARY KEY(run_id,ordinal)
);
CREATE TABLE imbalance.m05_commands(
 scope_kind text NOT NULL CHECK(scope_kind IN('org','agent')),scope_id uuid NOT NULL,request_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES imbalance.users(id),
 kind text NOT NULL,args_digest text NOT NULL CHECK(args_digest~'^[0-9a-f]{64}$'),result jsonb NOT NULL CHECK(octet_length(result::text)<=8192),
 PRIMARY KEY(scope_kind,scope_id,request_id)
);
DO $$DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['m05_memory','m05_lessons','m05_lesson_reviews','m05_transfers','m05_snapshots','m05_adoptions','m05_run_pins','m05_retrievals','m05_commands'] LOOP
 EXECUTE format('ALTER TABLE imbalance.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON imbalance.%I FROM PUBLIC,imbalance_app,imbalance_worker',t);
 END LOOP;
END $$;
-- Immutable bodies and immutable evidence; status/history transitions remain
-- through checked transactional operations. Runtime roles cannot edit any row.
CREATE TRIGGER m05_memory_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_memory FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE FUNCTION imbalance.m05_guard_lesson() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF to_jsonb(NEW)-ARRAY['state','revision'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['state','revision']
 OR NEW.revision<>OLD.revision+1 OR NOT (OLD.state='quarantined' AND NEW.state IN('validated','rejected') OR OLD.state='validated' AND NEW.state IN('superseded','revoked') OR OLD.state='superseded' AND NEW.state='revoked')
 THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION imbalance.m05_guard_transfer() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 IF to_jsonb(NEW)-ARRAY['state','revision','reviewer_id'] IS DISTINCT FROM to_jsonb(OLD)-ARRAY['state','revision','reviewer_id']
 OR NEW.revision<>OLD.revision+1 OR (OLD.reviewer_id IS NOT NULL AND NEW.reviewer_id IS DISTINCT FROM OLD.reviewer_id)
 OR NOT (OLD.state='consented' AND NEW.state IN('approved','rejected','revoked') OR OLD.state='approved' AND NEW.state='revoked')
 THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER m05_lesson_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_lessons FOR EACH ROW EXECUTE FUNCTION imbalance.m05_guard_lesson();
CREATE TRIGGER m05_transfer_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_transfers FOR EACH ROW EXECUTE FUNCTION imbalance.m05_guard_transfer();
CREATE TRIGGER m05_review_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_lesson_reviews FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE TRIGGER m05_snapshot_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_snapshots FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE TRIGGER m05_adoption_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_adoptions FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE TRIGGER m05_run_pin_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_run_pins FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE TRIGGER m05_retrieval_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_retrievals FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE TRIGGER m05_command_immutable BEFORE UPDATE OR DELETE ON imbalance.m05_commands FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();

-- MVP serialization across learning mutations, pinning and read reservations.
-- M03 worker locks task/run first. Learning API operations do not lock M03
-- task/run rows, preventing inversion with the existing authority lock order.
CREATE FUNCTION imbalance.m05_lock() RETURNS void LANGUAGE sql SET search_path=pg_catalog,imbalance AS $$
 SELECT pg_advisory_xact_lock(505011::bigint)
$$;
CREATE FUNCTION imbalance.m05_owner(o uuid,e uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o);
BEGIN IF e IS NOT NULL AND NOT EXISTS(SELECT 1 FROM imbalance.employments WHERE id=e AND organization_id=o) THEN
 RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF; RETURN a;
END $$;
CREATE FUNCTION imbalance.m05_creator(g uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor();
BEGIN IF NOT EXISTS(SELECT 1 FROM imbalance.agents WHERE id=g AND creator_id=a) THEN
 RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF; RETURN a;
END $$;
CREATE FUNCTION imbalance.m05_prior(sk text,s uuid,k uuid,a uuid,op text,b jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE p imbalance.m05_commands%ROWTYPE;
BEGIN
 IF k IS NULL OR b IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m05_lock();
 SELECT * INTO p FROM imbalance.m05_commands WHERE scope_kind=sk AND scope_id=s AND request_id=k;
 IF FOUND THEN
 IF p.actor_id IS DISTINCT FROM a OR p.kind IS DISTINCT FROM op OR p.args_digest IS DISTINCT FROM imbalance.m05_digest(b) THEN
 RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN p.result; END IF;
 IF op !~ '[.]revoke$' AND op<>'experience.clear' AND (SELECT count(*) FROM imbalance.m05_commands WHERE scope_kind=sk AND scope_id=s)>=4096 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION imbalance.m05_record(sk text,s uuid,k uuid,a uuid,op text,b jsonb,r jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN INSERT INTO imbalance.m05_commands VALUES(sk,s,k,a,op,imbalance.m05_digest(b),r); RETURN r; END $$;
CREATE FUNCTION imbalance.m05_memory_json(m imbalance.m05_memory) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',m.id,'scope',CASE WHEN m.employment_id IS NULL THEN 'organization' ELSE 'employment' END,
 'key',m.key,'kind',m.kind,'text',m.body,'tags',m.tags,'expiresAt',imbalance.m05_time(m.expires_at),'revision',m.revision,'revoked',m.revoked)
$$;
CREATE FUNCTION imbalance.m05_list_memory(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m05_owner(o,e);
 RETURN QUERY SELECT imbalance.m05_memory_json(m) FROM (SELECT DISTINCT ON(key) * FROM imbalance.m05_memory
 WHERE organization_id=o AND employment_id IS NOT DISTINCT FROM e ORDER BY key,revision DESC) m ORDER BY m.key LIMIT 128;
END $$;
CREATE FUNCTION imbalance.m05_write_memory(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m05_owner(o,e); p jsonb; args jsonb:=jsonb_build_array(e,b); m imbalance.m05_memory%ROWTYPE; expiry timestamptz; rev integer;
BEGIN
 IF NOT imbalance.m05_exact(b,ARRAY['key','kind','text','tags','expiresAt','expectedRevision']) OR NOT imbalance.m05_tag(b->'key')
 OR coalesce(b->>'kind' NOT IN('fact','decision','commitment'),true) OR NOT imbalance.m05_text(b->'text',1024) OR NOT imbalance.m05_tags(b->'tags')
 OR NOT imbalance.m05_int(b->'expectedRevision',0,2147483646) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 expiry:=imbalance.m05_expiry(b->'expiresAt'); p:=imbalance.m05_prior('org',o,k,a,'memory.write',args); IF p IS NOT NULL THEN RETURN p; END IF;
 SELECT * INTO m FROM imbalance.m05_memory WHERE organization_id=o AND employment_id IS NOT DISTINCT FROM e AND key=b->>'key' ORDER BY revision DESC LIMIT 1;
 rev:=coalesce(m.revision,0);
 IF rev IS DISTINCT FROM (b->>'expectedRevision')::numeric::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF rev=0 AND (SELECT count(DISTINCT key) FROM imbalance.m05_memory WHERE organization_id=o AND employment_id IS NOT DISTINCT FROM e)>=128 THEN
 RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m05_memory WHERE organization_id=o AND employment_id IS NOT DISTINCT FROM e)>=512 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m05_memory(organization_id,employment_id,key,kind,body,tags,expires_at,revision)
 VALUES(o,e,b->>'key',b->>'kind',b->>'text',b->'tags',expiry,rev+1) RETURNING * INTO m;
 PERFORM imbalance.audit(a,o,NULL,'m05.memory.write',m.id);
 RETURN imbalance.m05_record('org',o,k,a,'memory.write',args,imbalance.m05_memory_json(m));
END $$;
CREATE FUNCTION imbalance.m05_revoke_memory(o uuid,e uuid,i uuid,rev integer,k uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m05_owner(o,e); args jsonb:=jsonb_build_array(e,i,rev); p jsonb; m imbalance.m05_memory%ROWTYPE;
BEGIN
 IF rev IS NULL OR rev<1 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 p:=imbalance.m05_prior('org',o,k,a,'memory.revoke',args); IF p IS NOT NULL THEN RETURN p; END IF;
 SELECT * INTO m FROM imbalance.m05_memory WHERE id=i AND organization_id=o AND employment_id IS NOT DISTINCT FROM e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF m.revision IS DISTINCT FROM rev OR m.revoked OR EXISTS(SELECT 1 FROM imbalance.m05_memory n WHERE n.organization_id=o AND n.employment_id IS NOT DISTINCT FROM e AND n.key=m.key AND n.revision>m.revision) THEN
 RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 -- Revocation remains possible at the ordinary write quota; up to one extra
 -- tombstone per key can be appended, so total history stays bounded.
 INSERT INTO imbalance.m05_memory(organization_id,employment_id,key,kind,body,tags,expires_at,revision,revoked)
 VALUES(o,e,m.key,m.kind,m.body,m.tags,m.expires_at,rev+1,true) RETURNING * INTO m;
 PERFORM imbalance.audit(a,o,NULL,'m05.memory.revoke',m.id);
 RETURN imbalance.m05_record('org',o,k,a,'memory.revoke',args,imbalance.m05_memory_json(m));
END $$;
CREATE FUNCTION imbalance.m05_lesson_json(l imbalance.m05_lessons) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',l.id,'content',l.content,'state',l.state,'revision',l.revision,
 'evidenceDigest',l.evidence_digest,'sourceRunId',l.source_run_id,'supersedes',l.supersedes)
$$;
CREATE FUNCTION imbalance.m05_list_lessons(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e);
 RETURN QUERY SELECT imbalance.m05_lesson_json(l) FROM imbalance.m05_lessons l WHERE l.organization_id=o AND l.employment_id=e ORDER BY l.created_at DESC,l.id LIMIT 128;
END $$;
CREATE FUNCTION imbalance.m05_propose(rid uuid,f uuid,i integer,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; l imbalance.m05_lessons%ROWTYPE; d imbalance.m03_deliverables%ROWTYPE; expiry timestamptz; body jsonb; predecessor uuid; evid integer;
BEGIN
 r:=imbalance.m03_locked_run(rid,f,true);
 IF NOT r.provision_started OR r.sandbox_id IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF i IS NULL OR i NOT BETWEEN 1 AND 512 OR NOT imbalance.m05_exact(b,ARRAY['content','evidenceOrdinal','supersedes'])
 OR NOT imbalance.m05_lesson_valid(b->'content') OR NOT imbalance.m05_int(b->'evidenceOrdinal',1,512)
 OR NOT coalesce(b->'supersedes'='null'::jsonb OR imbalance.m05_uuid(b->'supersedes'),false)
 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 evid:=(b->>'evidenceOrdinal')::numeric::integer; IF evid>=i THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 expiry:=imbalance.m05_expiry(b->'content'->'expiresAt');
 body:=jsonb_set(b->'content','{expiresAt}',coalesce(to_jsonb(imbalance.m05_time(expiry)),'null'::jsonb));
 predecessor:=(b->>'supersedes')::uuid;
 PERFORM imbalance.m05_lock();
 r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO l FROM imbalance.m05_lessons WHERE source_run_id=rid AND ordinal=i;
 IF FOUND THEN
 IF l.content IS DISTINCT FROM body OR l.evidence_ordinal IS DISTINCT FROM evid OR l.supersedes IS DISTINCT FROM predecessor THEN
 RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_locked_run(rid,f,true); RETURN jsonb_build_object('id',l.id,'state','quarantined'); END IF;
 IF EXISTS(SELECT 1 FROM imbalance.m05_lessons WHERE source_run_id=rid AND evidence_ordinal=evid AND content=body AND supersedes IS NOT DISTINCT FROM predecessor) THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.m05_retrievals WHERE run_id=rid AND ordinal=i) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO d FROM imbalance.m03_deliverables WHERE run_id=rid AND ordinal=evid;
 IF NOT FOUND OR d.digest IS DISTINCT FROM encode(sha256(convert_to(d.content,'UTF8')),'hex') THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF predecessor IS NOT NULL AND NOT EXISTS(SELECT 1 FROM imbalance.m05_lessons WHERE id=predecessor AND organization_id=r.organization_id AND employment_id=r.employment_id
 AND content->>'topic'=body->>'topic' AND state='validated') THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m05_lessons WHERE organization_id=r.organization_id AND employment_id=r.employment_id)>=128
 OR (SELECT count(*) FROM imbalance.m05_lessons WHERE source_run_id=rid)>=8 THEN RAISE EXCEPTION 'BUDGET_EXHAUSTED' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_charge_storage(r,octet_length(body::text)+256);
 INSERT INTO imbalance.m05_lessons(organization_id,employment_id,source_run_id,ordinal,evidence_ordinal,evidence_digest,content,expires_at,supersedes)
 VALUES(r.organization_id,r.employment_id,rid,i,evid,d.digest,body,expiry,predecessor) RETURNING * INTO l;
 PERFORM imbalance.m03_locked_run(rid,f,true); RETURN jsonb_build_object('id',l.id,'state','quarantined');
END $$;
CREATE FUNCTION imbalance.m05_evidence_current(l imbalance.m05_lessons) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT EXISTS(SELECT 1 FROM imbalance.m03_runs r JOIN imbalance.m03_deliverables d ON d.run_id=r.id
 WHERE r.id=l.source_run_id AND r.organization_id=l.organization_id AND r.employment_id=l.employment_id
 AND r.state IN('submitted','failed') AND r.cleanup_confirmed AND r.receipt IS NOT NULL
 AND d.ordinal=l.evidence_ordinal AND d.digest=l.evidence_digest AND d.digest=encode(sha256(convert_to(d.content,'UTF8')),'hex'))
$$;
CREATE FUNCTION imbalance.m05_review_lesson(o uuid,e uuid,i uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); args jsonb:=jsonb_build_array(e,i,b); p jsonb; l imbalance.m05_lessons%ROWTYPE; old imbalance.m05_lessons%ROWTYPE; st text; op text;
BEGIN
 IF NOT imbalance.m05_exact(b,ARRAY['expectedRevision','decision','feedback']) OR NOT imbalance.m05_int(b->'expectedRevision',1,2147483646)
 OR coalesce(b->>'decision' NOT IN('validate','reject','revoke'),true) OR NOT imbalance.m05_text(b->'feedback',512) THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 op:='lesson.'||(b->>'decision'); p:=imbalance.m05_prior('org',o,k,a,op,args); IF p IS NOT NULL THEN RETURN p; END IF;
 SELECT * INTO l FROM imbalance.m05_lessons WHERE id=i AND organization_id=o AND employment_id=e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF l.revision IS DISTINCT FROM (b->>'expectedRevision')::numeric::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 CASE b->>'decision'
 WHEN 'validate' THEN
  IF l.state<>'quarantined' OR (l.expires_at IS NOT NULL AND l.expires_at<=clock_timestamp())
  OR NOT imbalance.m05_evidence_current(l) THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
  -- A shared topic can be applicable to overlapping assignments; never resolve
  -- contradictory advice by confidence or repetition. A correction must
  -- identify and supersede the sole active predecessor explicitly.
  IF EXISTS(SELECT 1 FROM imbalance.m05_lessons n WHERE n.organization_id=o AND n.employment_id=e AND n.state='validated'
  AND n.content->>'topic'=l.content->>'topic' AND n.id IS DISTINCT FROM l.supersedes)
  THEN RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
  IF l.supersedes IS NOT NULL THEN
   SELECT * INTO old FROM imbalance.m05_lessons WHERE id=l.supersedes AND organization_id=o AND employment_id=e AND state='validated' AND content->>'topic'=l.content->>'topic';
   IF NOT FOUND THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
   UPDATE imbalance.m05_lessons SET state='superseded',revision=revision+1 WHERE id=old.id RETURNING * INTO old;
   INSERT INTO imbalance.m05_lesson_reviews(lesson_id,revision,reviewer_id,state,feedback) VALUES(old.id,old.revision,a,'superseded','Explicit validated correction');
   UPDATE imbalance.m05_transfers SET state='revoked',revision=revision+1 WHERE source_lesson_id=old.id AND state IN('consented','approved');
   PERFORM imbalance.audit(a,o,NULL,'m05.lesson.superseded',old.id);
  END IF;
  st:='validated';
 WHEN 'reject' THEN
  IF l.state<>'quarantined' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF; st:='rejected';
 WHEN 'revoke' THEN
  IF l.state NOT IN('validated','superseded') THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF; st:='revoked';
  UPDATE imbalance.m05_transfers SET state='revoked',revision=revision+1 WHERE source_lesson_id=l.id AND state IN('consented','approved');
 ELSE RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001';
 END CASE;
 UPDATE imbalance.m05_lessons SET state=st,revision=revision+1 WHERE id=i RETURNING * INTO l;
 INSERT INTO imbalance.m05_lesson_reviews(lesson_id,revision,reviewer_id,state,feedback) VALUES(l.id,l.revision,a,st,b->>'feedback');
 PERFORM imbalance.audit(a,o,NULL,'m05.lesson.'||st,l.id);
 RETURN imbalance.m05_record('org',o,k,a,op,args,imbalance.m05_lesson_json(l));
END $$;

-- Conservative provenance: any credentialed/non-public connector effect in
-- the source employment blocks portable transfer. It may have contributed
-- to a later checkpoint or memory, and raw trace classification is not
-- sufficient proof of absence. No external model or text-based redactor runs.
CREATE FUNCTION imbalance.m05_portable_source(l imbalance.m05_lessons) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(l.state='validated' AND (l.expires_at IS NULL OR l.expires_at>clock_timestamp()) AND imbalance.m05_evidence_current(l)
 AND NOT EXISTS(SELECT 1 FROM imbalance.m03_runs r JOIN imbalance.m04_effects x ON x.run_id=r.id
 WHERE r.organization_id=l.organization_id AND r.employment_id=l.employment_id AND x.operation<>'research.fetch'),false)
$$;
CREATE FUNCTION imbalance.m05_transfer_current(t imbalance.m05_transfers) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(t.state='approved' AND t.reviewer_id IS NOT NULL AND t.reviewer_id<>t.consenter_id AND EXISTS(
 SELECT 1 FROM imbalance.m05_lessons l JOIN imbalance.employments e ON e.id=l.employment_id AND e.organization_id=l.organization_id
 JOIN imbalance.organizations o ON o.id=e.organization_id JOIN imbalance.agents g ON g.id=e.agent_id
 WHERE l.id=t.source_lesson_id AND l.revision=t.source_revision AND g.id=t.agent_id AND o.owner_id=t.consenter_id
 AND g.creator_id=t.reviewer_id AND imbalance.m05_portable_source(l)),false)
$$;
CREATE FUNCTION imbalance.m05_transfer_json(t imbalance.m05_transfers) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',t.id,'content',t.content,'digest',t.digest,'state',t.state,'revision',t.revision)
$$;
CREATE FUNCTION imbalance.m05_list_transfers(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e);
 RETURN QUERY SELECT imbalance.m05_transfer_json(t) FROM imbalance.m05_transfers t JOIN imbalance.m05_lessons l ON l.id=t.source_lesson_id
 WHERE l.organization_id=o AND l.employment_id=e ORDER BY t.created_at DESC,t.id LIMIT 128;
END $$;
CREATE FUNCTION imbalance.m05_consent_transfer(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); p jsonb; args jsonb:=jsonb_build_array(e,b); l imbalance.m05_lessons%ROWTYPE; t imbalance.m05_transfers%ROWTYPE; creator uuid; g uuid;
BEGIN
 IF NOT imbalance.m05_exact(b,ARRAY['lessonId','expectedRevision','content']) OR NOT imbalance.m05_uuid(b->'lessonId') OR NOT imbalance.m05_int(b->'expectedRevision',1,2147483646)
 OR NOT imbalance.m05_portable(b->'content') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 p:=imbalance.m05_prior('org',o,k,a,'transfer.consent',args); IF p IS NOT NULL THEN RETURN p; END IF;
 SELECT * INTO l FROM imbalance.m05_lessons WHERE id=(b->>'lessonId')::uuid AND organization_id=o AND employment_id=e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF l.revision IS DISTINCT FROM (b->>'expectedRevision')::numeric::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT ag.id,ag.creator_id INTO g,creator FROM imbalance.agents ag JOIN imbalance.employments ep ON ep.agent_id=ag.id WHERE ep.id=e AND ep.organization_id=o;
 IF creator IS NULL OR creator=a OR NOT imbalance.m05_portable_source(l) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m05_transfers x JOIN imbalance.m05_lessons ln ON ln.id=x.source_lesson_id WHERE ln.employment_id=e AND ln.organization_id=o)>=128 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 -- Deduplicate only within this employment. Cross-employer duplicate
 -- detection here would reveal another employer's private consent activity.
 IF EXISTS(SELECT 1 FROM imbalance.m05_transfers x JOIN imbalance.m05_lessons ln ON ln.id=x.source_lesson_id
  WHERE ln.organization_id=o AND ln.employment_id=e AND x.content=b->'content' AND x.state IN('consented','approved')) THEN
 RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m05_transfers(agent_id,source_lesson_id,source_revision,consenter_id,content,digest)
 VALUES(g,l.id,l.revision,a,b->'content',imbalance.m05_digest(b->'content')) RETURNING * INTO t;
 PERFORM imbalance.audit(a,o,NULL,'m05.transfer.consented',t.id);
 RETURN imbalance.m05_record('org',o,k,a,'transfer.consent',args,imbalance.m05_transfer_json(t));
END $$;
CREATE FUNCTION imbalance.m05_transfer_decision_valid(b jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(b,ARRAY['expectedRevision','digest','decision']) AND imbalance.m05_int(b->'expectedRevision',1,2147483646)
 AND jsonb_typeof(b->'digest')='string' AND b->>'digest'~'^[0-9a-f]{64}$' AND b->>'decision' IN('approve','reject','revoke'),false)
$$;
CREATE FUNCTION imbalance.m05_source_revoke(o uuid,e uuid,i uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); args jsonb:=jsonb_build_array(e,i,b); p jsonb; t imbalance.m05_transfers%ROWTYPE;
BEGIN
 IF NOT imbalance.m05_transfer_decision_valid(b) OR b->>'decision'<>'revoke' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 p:=imbalance.m05_prior('org',o,k,a,'transfer.source.revoke',args); IF p IS NOT NULL THEN RETURN p; END IF;
 SELECT t0.* INTO t FROM imbalance.m05_transfers t0 JOIN imbalance.m05_lessons l ON l.id=t0.source_lesson_id WHERE t0.id=i AND l.organization_id=o AND l.employment_id=e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF t.revision IS DISTINCT FROM (b->>'expectedRevision')::numeric::integer OR t.digest IS DISTINCT FROM b->>'digest' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF t.state NOT IN('consented','approved') THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m05_transfers SET state='revoked',revision=revision+1 WHERE id=i RETURNING * INTO t;
 PERFORM imbalance.audit(a,o,NULL,'m05.transfer.revoked',i);
 RETURN imbalance.m05_record('org',o,k,a,'transfer.source.revoke',args,imbalance.m05_transfer_json(t));
END $$;
CREATE FUNCTION imbalance.m05_creator_transfers(g uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m05_creator(g);
 RETURN QUERY SELECT imbalance.m05_transfer_json(t) FROM imbalance.m05_transfers t WHERE t.agent_id=g ORDER BY CASE WHEN t.state='consented' THEN 0 ELSE 1 END,t.created_at DESC,t.id LIMIT 128;
END $$;
CREATE FUNCTION imbalance.m05_review_transfer(g uuid,i uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m05_creator(g); args jsonb:=jsonb_build_array(i,b); p jsonb; t imbalance.m05_transfers%ROWTYPE; l imbalance.m05_lessons%ROWTYPE; op text; st text;
BEGIN
 IF NOT imbalance.m05_transfer_decision_valid(b) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 op:='transfer.creator.'||(b->>'decision'); p:=imbalance.m05_prior('agent',g,k,a,op,args); IF p IS NOT NULL THEN RETURN p; END IF;
 SELECT * INTO t FROM imbalance.m05_transfers WHERE id=i AND agent_id=g;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF t.revision IS DISTINCT FROM (b->>'expectedRevision')::numeric::integer OR t.digest IS DISTINCT FROM b->>'digest' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF t.consenter_id=a THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 CASE b->>'decision'
 WHEN 'approve' THEN
  IF t.state<>'consented' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
  SELECT * INTO l FROM imbalance.m05_lessons WHERE id=t.source_lesson_id;
  IF NOT FOUND OR l.revision IS DISTINCT FROM t.source_revision OR NOT imbalance.m05_portable_source(l) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  st:='approved';
 WHEN 'reject' THEN
  IF t.state<>'consented' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF; st:='rejected';
 WHEN 'revoke' THEN
  IF t.state NOT IN('consented','approved') THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF; st:='revoked';
 ELSE RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001';
 END CASE;
 UPDATE imbalance.m05_transfers SET reviewer_id=a,state=st,revision=revision+1 WHERE id=i RETURNING * INTO t;
 -- Creator audit omits source organization.
 PERFORM imbalance.audit(a,NULL,a,'m05.transfer.'||st,i);
 RETURN imbalance.m05_record('agent',g,k,a,op,args,imbalance.m05_transfer_json(t));
END $$;
CREATE FUNCTION imbalance.m05_snapshot_json(s imbalance.m05_snapshots) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',s.id,'digest',s.digest,'transferIds',to_jsonb(s.transfer_ids),'previousId',s.previous_id,'createdAt',imbalance.m05_time(s.created_at))
$$;
CREATE FUNCTION imbalance.m05_snapshot_current(s imbalance.m05_snapshots) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(s.id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM unnest(s.transfer_ids) i LEFT JOIN imbalance.m05_transfers t ON t.id=i AND t.agent_id=s.agent_id
 WHERE t.id IS NULL OR NOT imbalance.m05_transfer_current(t)),false)
$$;
CREATE FUNCTION imbalance.m05_list_snapshots(g uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m05_creator(g);
 RETURN QUERY SELECT imbalance.m05_snapshot_json(s) FROM imbalance.m05_snapshots s WHERE s.agent_id=g ORDER BY s.created_at DESC,s.id LIMIT 128;
END $$;
CREATE FUNCTION imbalance.m05_publish_snapshot(g uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m05_creator(g); p jsonb; s imbalance.m05_snapshots%ROWTYPE; ids uuid[]; predecessor uuid; h text;
BEGIN
 IF NOT imbalance.m05_exact(b,ARRAY['transferIds','previousId']) OR jsonb_typeof(b->'transferIds') IS DISTINCT FROM 'array'
 OR NOT coalesce(b->'previousId'='null'::jsonb OR imbalance.m05_uuid(b->'previousId'),false) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF jsonb_array_length(b->'transferIds')>64 OR EXISTS(SELECT 1 FROM jsonb_array_elements(b->'transferIds') x WHERE NOT imbalance.m05_uuid(x)) THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT coalesce(array_agg((x#>>'{}')::uuid ORDER BY (x#>>'{}')::uuid),'{}'::uuid[]) INTO ids FROM jsonb_array_elements(b->'transferIds') x;
 IF cardinality(ids)<>(SELECT count(DISTINCT id) FROM unnest(ids) id) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 predecessor:=(b->>'previousId')::uuid;
 p:=imbalance.m05_prior('agent',g,k,a,'snapshot.publish',b); IF p IS NOT NULL THEN RETURN p; END IF;
 IF predecessor IS NOT NULL AND NOT EXISTS(SELECT 1 FROM imbalance.m05_snapshots WHERE id=predecessor AND agent_id=g) THEN
 RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(ids) i LEFT JOIN imbalance.m05_transfers t ON t.id=i AND t.agent_id=g
 WHERE t.id IS NULL OR NOT imbalance.m05_transfer_current(t)) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(DISTINCT t.digest) FROM imbalance.m05_transfers t WHERE t.id=ANY(ids))<>cardinality(ids) THEN
 RAISE EXCEPTION 'CONFLICT' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m05_snapshots WHERE agent_id=g)>=128 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 SELECT imbalance.m05_digest(jsonb_build_array('m05-snapshot-v1',g,predecessor,coalesce(jsonb_agg(jsonb_build_array(t.id,t.digest) ORDER BY t.id),'[]'::jsonb)))
 INTO h FROM imbalance.m05_transfers t WHERE t.id=ANY(ids);
 INSERT INTO imbalance.m05_snapshots(agent_id,digest,transfer_ids,previous_id) VALUES(g,h,ids,predecessor) RETURNING * INTO s;
 PERFORM imbalance.audit(a,NULL,a,'m05.snapshot.published',s.id);
 RETURN imbalance.m05_record('agent',g,k,a,'snapshot.publish',b,imbalance.m05_snapshot_json(s));
END $$;
CREATE FUNCTION imbalance.m05_employer_snapshots(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e);
 RETURN QUERY SELECT jsonb_build_object('id',s.id,'digest',s.digest,'count',cardinality(s.transfer_ids),'createdAt',imbalance.m05_time(s.created_at))
 FROM imbalance.m05_snapshots s JOIN imbalance.employments p ON p.agent_id=s.agent_id
 WHERE p.id=e AND p.organization_id=o AND imbalance.m05_snapshot_current(s) ORDER BY s.created_at DESC,s.id LIMIT 128;
END $$;
CREATE FUNCTION imbalance.m05_adoption_json(p uuid,s uuid,rev integer) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('pinId',p,'snapshotId',s,'revision',rev)
$$;
CREATE FUNCTION imbalance.m05_get_adoption(o uuid,e uuid,p uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE m imbalance.m05_adoptions%ROWTYPE;
BEGIN PERFORM imbalance.m04_employment_owner(o,e);
 IF NOT EXISTS(SELECT 1 FROM imbalance.m03_execution_pins WHERE id=p AND organization_id=o AND employment_id=e) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO m FROM imbalance.m05_adoptions WHERE pin_id=p ORDER BY revision DESC LIMIT 1;
 RETURN imbalance.m05_adoption_json(p,m.snapshot_id,coalesce(m.revision,0));
END $$;
CREATE FUNCTION imbalance.m05_adopt(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); args jsonb:=jsonb_build_array(e,b); p jsonb; pin uuid; snap uuid; g uuid; m imbalance.m05_adoptions%ROWTYPE; s imbalance.m05_snapshots%ROWTYPE; op text;
BEGIN
 IF NOT imbalance.m05_exact(b,ARRAY['pinId','snapshotId','expectedRevision']) OR NOT imbalance.m05_uuid(b->'pinId')
 OR NOT coalesce(b->'snapshotId'='null'::jsonb OR imbalance.m05_uuid(b->'snapshotId'),false) OR NOT imbalance.m05_int(b->'expectedRevision',0,2147483646) THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 pin:=(b->>'pinId')::uuid; snap:=(b->>'snapshotId')::uuid; op:=CASE WHEN snap IS NULL THEN 'experience.clear' ELSE 'experience.adopt' END;
 -- Claim locks the selected M03 pin FOR UPDATE before its run-pinning
 -- trigger acquires the learning lock. Acquire the FK's KEY SHARE first.
 SELECT agent_id INTO g FROM imbalance.m03_execution_pins WHERE id=pin AND organization_id=o AND employment_id=e FOR KEY SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 p:=imbalance.m05_prior('org',o,k,a,op,args); IF p IS NOT NULL THEN RETURN p; END IF;
 IF snap IS NOT NULL AND NOT imbalance.m03_pin_current(pin) THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO m FROM imbalance.m05_adoptions WHERE pin_id=pin ORDER BY revision DESC LIMIT 1;
 IF coalesce(m.revision,0) IS DISTINCT FROM (b->>'expectedRevision')::numeric::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 -- No extra revisions for repeating an unchanged adoption. Opt-out always
 -- allowed even at the ordinary adoption quota.
 IF snap IS NOT DISTINCT FROM m.snapshot_id THEN
  IF (SELECT count(*) FROM imbalance.m05_commands WHERE scope_kind='org' AND scope_id=o)>=4096 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  RETURN imbalance.m05_record('org',o,k,a,op,args,imbalance.m05_adoption_json(pin,m.snapshot_id,coalesce(m.revision,0)));
 END IF;
 IF snap IS NOT NULL THEN
  SELECT * INTO s FROM imbalance.m05_snapshots WHERE id=snap AND agent_id=g;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF NOT imbalance.m05_snapshot_current(s) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF coalesce(m.revision,0)>=256 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 END IF;
 INSERT INTO imbalance.m05_adoptions(pin_id,revision,snapshot_id) VALUES(pin,coalesce(m.revision,0)+1,snap) RETURNING * INTO m;
 PERFORM imbalance.audit(a,o,NULL,op,m.pin_id);
 RETURN imbalance.m05_record('org',o,k,a,op,args,imbalance.m05_adoption_json(pin,m.snapshot_id,m.revision));
END $$;

-- Existing runs intentionally have no experience row and remain empty. New
-- runs capture immutable snapshot/lesson identifier set inside claim txn.
CREATE FUNCTION imbalance.m05_pin_run() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE snap uuid; lessons uuid[];
BEGIN
 PERFORM imbalance.m05_lock();
 SELECT snapshot_id INTO snap FROM imbalance.m05_adoptions WHERE pin_id=NEW.pin_id ORDER BY revision DESC LIMIT 1;
 SELECT coalesce(array_agg(l.id ORDER BY l.id),'{}'::uuid[]) INTO lessons FROM imbalance.m05_lessons l
 WHERE l.organization_id=NEW.organization_id AND l.employment_id=NEW.employment_id AND l.state='validated'
 AND (l.expires_at IS NULL OR l.expires_at>clock_timestamp());
 INSERT INTO imbalance.m05_run_pins VALUES(NEW.id,snap,lessons);
 RETURN NEW;
END $$;
CREATE TRIGGER m05_pin_run AFTER INSERT ON imbalance.m03_runs FOR EACH ROW EXECUTE FUNCTION imbalance.m05_pin_run();

CREATE FUNCTION imbalance.m05_memory_current(m imbalance.m05_memory) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(NOT m.revoked AND (m.expires_at IS NULL OR m.expires_at>clock_timestamp()) AND NOT EXISTS(SELECT 1 FROM imbalance.m05_memory n
 WHERE n.organization_id=m.organization_id AND n.employment_id IS NOT DISTINCT FROM m.employment_id AND n.key=m.key AND n.revision>m.revision),false)
$$;
CREATE FUNCTION imbalance.m05_lesson_current(l imbalance.m05_lessons) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(l.state='validated' AND (l.expires_at IS NULL OR l.expires_at>clock_timestamp()) AND imbalance.m05_evidence_current(l),false)
$$;
CREATE FUNCTION imbalance.m05_memory_item(m imbalance.m05_memory) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',m.id,'scope',CASE WHEN m.employment_id IS NULL THEN 'organization' ELSE 'employment' END,'text',m.body,'tags',m.tags,
 'confidence',NULL,'kind',m.kind,'expiresAt',imbalance.m05_time(m.expires_at),'digest',imbalance.m05_digest(imbalance.m05_memory_json(m)))
$$;
CREATE FUNCTION imbalance.m05_lesson_item(l imbalance.m05_lessons) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',l.id,'scope','employment','text',
 (l.content->>'topic')||': '||(SELECT string_agg(x,'; ' ORDER BY ordinality) FROM jsonb_array_elements_text(l.content->'procedure') WITH ORDINALITY AS p(x,ordinality))
 ||CASE WHEN jsonb_array_length(l.content->'exceptions')>0 THEN ' Exceptions: '||(SELECT string_agg(x,'; ' ORDER BY ordinality) FROM jsonb_array_elements_text(l.content->'exceptions') WITH ORDINALITY AS p(x,ordinality)) ELSE '' END,
 'tags',l.content->'applicability','confidence',(l.content->>'confidence')::numeric::integer,'kind','procedure','expiresAt',imbalance.m05_time(l.expires_at),'digest',imbalance.m05_digest(l.content))
$$;
CREATE FUNCTION imbalance.m05_transfer_item(t imbalance.m05_transfers) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',t.id,'scope','professional','text',t.content->>'technique','tags',CASE WHEN t.content->>'context'='general' THEN '[]'::jsonb ELSE jsonb_build_array(t.content->>'context') END,'confidence',NULL,'kind','procedure','expiresAt',NULL,'digest',t.digest)
$$;
CREATE FUNCTION imbalance.m05_receipt_current(r imbalance.m03_runs,x imbalance.m05_retrievals) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(x.run_id=r.id AND NOT EXISTS(
 SELECT 1 FROM unnest(x.memory_ids) i LEFT JOIN imbalance.m05_memory m ON m.id=i AND m.organization_id=r.organization_id AND (m.employment_id IS NULL OR m.employment_id=r.employment_id)
 WHERE m.id IS NULL OR NOT imbalance.m05_memory_current(m))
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
CREATE FUNCTION imbalance.m05_retrieval_current(rid uuid,f uuid,i integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; x imbalance.m05_retrievals%ROWTYPE; ok boolean;
BEGIN r:=imbalance.m03_locked_run(rid,f,true); PERFORM imbalance.m05_lock(); r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO x FROM imbalance.m05_retrievals WHERE run_id=rid AND ordinal=i;
 IF NOT FOUND THEN RETURN false; END IF;
 ok:=imbalance.m05_receipt_current(r,x); PERFORM imbalance.m03_locked_run(rid,f,true); RETURN ok;
END $$;
CREATE FUNCTION imbalance.m05_retrieval_candidates(rid uuid,f uuid,i integer,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; x imbalance.m05_retrievals%ROWTYPE; pin imbalance.m05_run_pins%ROWTYPE;
 cap integer; budget integer; result jsonb; cnt integer; total bigint; memory_ids uuid[]; lesson_ids uuid[]; transfer_ids uuid[]; truncated boolean;
BEGIN
 r:=imbalance.m03_locked_run(rid,f,true);
 IF NOT r.provision_started OR r.sandbox_id IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF i IS NULL OR i NOT BETWEEN 1 AND 512 OR NOT imbalance.m05_exact(b,ARRAY['query','tags','context','byteBudget','limit'])
 OR NOT imbalance.m05_text(b->'query',512) OR NOT imbalance.m05_tags(b->'tags') OR NOT imbalance.m05_context(b->'context')
 OR NOT imbalance.m05_int(b->'byteBudget',256,8192) OR NOT imbalance.m05_int(b->'limit',1,16) THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 budget:=(b->>'byteBudget')::numeric::integer; cap:=least(16384,(r.reserved->>'maxTokens')::integer/2);
 PERFORM imbalance.m05_lock();
 r:=imbalance.m03_locked_run(rid,f,true);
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
    WHERE organization_id=r.organization_id AND (employment_id IS NULL OR employment_id=r.employment_id)
    ORDER BY employment_id,key,revision DESC) m WHERE imbalance.m05_memory_current(m)
   UNION ALL
   SELECT l.id,'lesson',imbalance.m05_lesson_item(l) FROM imbalance.m05_lessons l
   WHERE l.id=ANY(pin.lesson_ids) AND l.organization_id=r.organization_id AND l.employment_id=r.employment_id AND imbalance.m05_lesson_current(l)
   AND (b->'tags'||jsonb_build_array(b->>'context')) @> (l.content->'applicability')
   UNION ALL
   SELECT t.id,'transfer',imbalance.m05_transfer_item(t) FROM imbalance.m05_snapshots s JOIN imbalance.m03_execution_pins ep ON ep.id=r.pin_id AND ep.agent_id=s.agent_id
   JOIN imbalance.m05_transfers t ON t.id=ANY(s.transfer_ids) AND t.agent_id=s.agent_id
   WHERE s.id=pin.snapshot_id AND imbalance.m05_transfer_current(t) AND t.content->>'context' IN('general',b->>'context')
  ), ranked AS (
   SELECT *,row_number() OVER(ORDER BY CASE WHEN item->'tags' ?| ARRAY(SELECT jsonb_array_elements_text(b->'tags')) THEN 0 ELSE 1 END,
    CASE WHEN strpos(lower(item->>'text'),lower(b->>'query'))>0 THEN 0 ELSE 1 END,typ,id) AS pos FROM eligible ORDER BY pos LIMIT 257
  )
  SELECT coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='memory' AND pos<=256),'{}'::uuid[]),
   coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='lesson' AND pos<=256),'{}'::uuid[]),
   coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='transfer' AND pos<=256),'{}'::uuid[]),count(*)>256
  INTO memory_ids,lesson_ids,transfer_ids,truncated FROM ranked;
  PERFORM imbalance.m03_charge_storage(r,octet_length(b::text)+64+16*(cardinality(memory_ids)+cardinality(lesson_ids)+cardinality(transfer_ids)));
  INSERT INTO imbalance.m05_retrievals VALUES(rid,i,b,budget,memory_ids,lesson_ids,transfer_ids,truncated) RETURNING * INTO x;
 END IF;
 SELECT coalesce(jsonb_agg(item ORDER BY id),'[]'::jsonb) INTO result FROM (
 SELECT m.id,imbalance.m05_memory_item(m) item FROM imbalance.m05_memory m WHERE m.id=ANY(x.memory_ids)
 UNION ALL SELECT l.id,imbalance.m05_lesson_item(l) FROM imbalance.m05_lessons l WHERE l.id=ANY(x.lesson_ids)
 UNION ALL SELECT t.id,imbalance.m05_transfer_item(t) FROM imbalance.m05_transfers t WHERE t.id=ANY(x.transfer_ids)
 ) q;
 IF NOT imbalance.m05_receipt_current(r,x) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_locked_run(rid,f,true);
 RETURN jsonb_build_object('snapshotId',pin.snapshot_id,'items',result,'truncated',x.truncated);
END $$;

DO $$DECLARE s record; BEGIN
 FOR s IN SELECT p.oid::regprocedure AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND p.proname LIKE 'm05_%'
 LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,imbalance_app,imbalance_worker',s.fn); END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION imbalance.m05_list_memory(uuid,uuid),imbalance.m05_write_memory(uuid,uuid,uuid,jsonb),imbalance.m05_revoke_memory(uuid,uuid,uuid,integer,uuid),
 imbalance.m05_list_lessons(uuid,uuid),imbalance.m05_review_lesson(uuid,uuid,uuid,uuid,jsonb),imbalance.m05_list_transfers(uuid,uuid),
 imbalance.m05_consent_transfer(uuid,uuid,uuid,jsonb),imbalance.m05_source_revoke(uuid,uuid,uuid,uuid,jsonb),
 imbalance.m05_creator_transfers(uuid),imbalance.m05_review_transfer(uuid,uuid,uuid,jsonb),imbalance.m05_list_snapshots(uuid),imbalance.m05_publish_snapshot(uuid,uuid,jsonb),
 imbalance.m05_employer_snapshots(uuid,uuid),imbalance.m05_adopt(uuid,uuid,uuid,jsonb),imbalance.m05_get_adoption(uuid,uuid,uuid) TO imbalance_app;
GRANT EXECUTE ON FUNCTION imbalance.m05_propose(uuid,uuid,integer,jsonb),imbalance.m05_retrieval_candidates(uuid,uuid,integer,jsonb),
 imbalance.m05_retrieval_current(uuid,uuid,integer) TO imbalance_worker;
