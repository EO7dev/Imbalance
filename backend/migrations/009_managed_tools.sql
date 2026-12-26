-- Additive M04 control-plane and effect journal. No provider credentials are
-- exposed through the application role. Existing immutable pins remain unchanged.
SET LOCAL search_path=pg_catalog,imbalance;
CREATE OR REPLACE FUNCTION imbalance.m02_tool_ids_valid(p_value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF p_value IS NULL OR jsonb_typeof(p_value)<>'array' OR jsonb_array_length(p_value)>7 THEN RETURN false; END IF;
 RETURN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_value) x WHERE jsonb_typeof(x)<>'string' OR x#>>'{}' NOT IN
 ('research.read','github.read','email.read','email.draft','email.send','calendar.read','calendar.write'))
 AND (SELECT count(DISTINCT x) FROM jsonb_array_elements(p_value) x)=jsonb_array_length(p_value);
END $$;
CREATE OR REPLACE FUNCTION imbalance.list_m02_tools()
RETURNS TABLE(id text,version integer,risk text,requires_approval boolean,executable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM imbalance.require_actor();
 RETURN QUERY VALUES ('research.read',1,'read',false,false),('github.read',1,'read',false,false),
 ('email.read',1,'read',false,false),('email.draft',1,'draft',false,false),('email.send',1,'write',true,false),
 ('calendar.read',1,'read',false,false),('calendar.write',1,'write',true,false);
END $$;
CREATE FUNCTION imbalance.m04_operation(op text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT CASE op WHEN 'research.search' THEN 'research.read' WHEN 'research.fetch' THEN 'research.read'
 WHEN 'github.repository' THEN 'github.read' WHEN 'github.source' THEN 'github.read' WHEN 'github.issues' THEN 'github.read' WHEN 'github.pulls' THEN 'github.read' WHEN 'github.ci' THEN 'github.read' WHEN 'github.logs' THEN 'github.read'
 WHEN 'email.list' THEN 'email.read' WHEN 'email.read' THEN 'email.read' WHEN 'email.draft' THEN 'email.draft' WHEN 'email.send' THEN 'email.send'
 WHEN 'calendar.list' THEN 'calendar.read' WHEN 'calendar.get' THEN 'calendar.read' WHEN 'calendar.create' THEN 'calendar.write' END
$$;
CREATE FUNCTION imbalance.m04_provider(op text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT CASE WHEN op='research.search' THEN 'tavily' WHEN op='research.fetch' THEN NULL WHEN op LIKE 'github.%' THEN 'github' WHEN op LIKE 'email.%' OR op LIKE 'calendar.%' THEN 'google' END
$$;
CREATE FUNCTION imbalance.m04_scope(op text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT CASE op WHEN 'research.search' THEN 'search:read' WHEN 'github.repository' THEN 'metadata:read' WHEN 'github.source' THEN 'contents:read'
 WHEN 'github.issues' THEN 'issues:read' WHEN 'github.pulls' THEN 'pull_requests:read' WHEN 'github.ci' THEN 'actions:read' WHEN 'github.logs' THEN 'actions:read'
 WHEN 'email.list' THEN 'https://www.googleapis.com/auth/gmail.readonly' WHEN 'email.read' THEN 'https://www.googleapis.com/auth/gmail.readonly'
 WHEN 'email.send' THEN 'https://www.googleapis.com/auth/gmail.send' WHEN 'calendar.list' THEN 'https://www.googleapis.com/auth/calendar.events.readonly'
 WHEN 'calendar.get' THEN 'https://www.googleapis.com/auth/calendar.events.readonly' WHEN 'calendar.create' THEN 'https://www.googleapis.com/auth/calendar.events' END
$$;
CREATE FUNCTION imbalance.m04_scopes_valid(provider text,scopes jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF scopes IS NULL OR jsonb_typeof(scopes)<>'array' THEN RETURN false; END IF;
 RETURN jsonb_array_length(scopes) BETWEEN 1 AND 16 AND (SELECT count(DISTINCT x) FROM jsonb_array_elements(scopes) x)=jsonb_array_length(scopes)
 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(scopes) x WHERE jsonb_typeof(x)<>'string' OR NOT CASE provider
 WHEN 'github' THEN x#>>'{}' IN('metadata:read','contents:read','issues:read','pull_requests:read','actions:read')
 WHEN 'tavily' THEN x#>>'{}'='search:read'
 WHEN 'google' THEN x#>>'{}' IN('https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.events') ELSE false END);
END $$;
CREATE TABLE imbalance.m04_connections (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES imbalance.organizations(id),
 provider text NOT NULL CHECK(provider IN('tavily','github','google')),name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
 resource text NOT NULL CHECK(length(resource) BETWEEN 1 AND 256 AND resource ~ '^[!-~]+$'),
 scopes jsonb NOT NULL CHECK(imbalance.m04_scopes_valid(provider,scopes)),
 revision integer NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 2147483646),
 credential_revision integer NOT NULL DEFAULT 0 CHECK(credential_revision>=0),
 state text NOT NULL DEFAULT 'unverified' CHECK(state IN('unverified','verified','revoked')),
 expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(state<>'verified' OR credential_revision>0), UNIQUE(id,organization_id)
);
CREATE TABLE imbalance.m04_connection_secrets (
 connection_id uuid NOT NULL,organization_id uuid NOT NULL,revision integer NOT NULL CHECK(revision>0),
 envelope jsonb NOT NULL CHECK(jsonb_typeof(envelope)='object' AND octet_length(envelope::text)<=32768),
 PRIMARY KEY(connection_id,revision),FOREIGN KEY(connection_id,organization_id) REFERENCES imbalance.m04_connections(id,organization_id)
);
CREATE TABLE imbalance.m04_commands(
 organization_id uuid NOT NULL REFERENCES imbalance.organizations(id),request_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES imbalance.users(id),kind text NOT NULL,args jsonb NOT NULL,result_id uuid NOT NULL,
 PRIMARY KEY(organization_id,request_id),CHECK(octet_length(args::text)<=32768)
);
CREATE TABLE imbalance.m04_grants(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,employment_id uuid NOT NULL,pin_id uuid NOT NULL,
 operation text NOT NULL CHECK(imbalance.m04_operation(operation) IS NOT NULL),version integer NOT NULL CHECK(version=1),
 connection_id uuid,connection_revision integer,resource text NOT NULL CHECK(length(resource) BETWEEN 1 AND 256),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),status text NOT NULL DEFAULT 'active' CHECK(status IN('active','revoked')),
 FOREIGN KEY(pin_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id),
 FOREIGN KEY(connection_id,organization_id) REFERENCES imbalance.m04_connections(id,organization_id),
 CHECK((operation='research.fetch' AND connection_id IS NULL AND connection_revision IS NULL AND resource='public-web') OR
 (operation<>'research.fetch' AND connection_id IS NOT NULL AND connection_revision>0)), UNIQUE(id,organization_id,employment_id)
);
CREATE UNIQUE INDEX m04_unique_active_grant ON imbalance.m04_grants(pin_id,operation,resource) WHERE status='active';
CREATE TABLE imbalance.m04_approvals(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),run_id uuid NOT NULL REFERENCES imbalance.m03_runs(id),
 fence uuid NOT NULL,requested_ordinal integer NOT NULL CHECK(requested_ordinal BETWEEN 1 AND 512),grant_id uuid NOT NULL REFERENCES imbalance.m04_grants(id),grant_revision integer NOT NULL,
 operation text NOT NULL CHECK(operation IN('email.send','calendar.create')),version integer NOT NULL CHECK(version=1),
 arguments jsonb NOT NULL CHECK(imbalance.m03_json_bounded(arguments)),digest text NOT NULL CHECK(digest~'^[0-9a-f]{64}$'),
 expires_at timestamptz NOT NULL,state text NOT NULL DEFAULT 'pending' CHECK(state IN('pending','approved','denied','consumed','expired','revoked')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),approver_id uuid REFERENCES imbalance.users(id),
 UNIQUE(run_id,grant_id,digest),UNIQUE(run_id,requested_ordinal)
);
CREATE TABLE imbalance.m04_effects(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),run_id uuid NOT NULL REFERENCES imbalance.m03_runs(id),fence uuid NOT NULL,
 ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 512),grant_id uuid NOT NULL REFERENCES imbalance.m04_grants(id),
 grant_revision integer NOT NULL,operation text NOT NULL CHECK(imbalance.m04_operation(operation) IS NOT NULL),version integer NOT NULL CHECK(version=1),
 arguments jsonb NOT NULL CHECK(imbalance.m03_json_bounded(arguments)),request_digest text NOT NULL CHECK(request_digest~'^[0-9a-f]{64}$'),
 approval_id uuid UNIQUE REFERENCES imbalance.m04_approvals(id),
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN('reserved','dispatching','completed','failed','unknown','partial')),
 reserved_units integer NOT NULL CHECK(reserved_units BETWEEN 1 AND 32), units integer CHECK(units BETWEEN 0 AND reserved_units),
 external_reference text CHECK(length(external_reference)<=512 AND external_reference !~ '[[:cntrl:]]'),
 result jsonb CHECK(result IS NULL OR imbalance.m03_json_bounded(result)), result_digest text CHECK(result_digest~'^[0-9a-f]{64}$'),dispatch_at timestamptz,settled_at timestamptz,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(run_id,ordinal),CHECK((state IN('reserved','dispatching','unknown') AND units IS NULL) OR (state IN('completed','failed','partial') AND units IS NOT NULL))
);
DO $$DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['m04_connections','m04_connection_secrets','m04_commands','m04_grants','m04_approvals','m04_effects'] LOOP
 EXECUTE format('ALTER TABLE imbalance.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON imbalance.%I FROM PUBLIC,imbalance_app,imbalance_worker',t);
 END LOOP;
END $$;
CREATE FUNCTION imbalance.m04_connection_json(c imbalance.m04_connections) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',c.id,'organizationId',c.organization_id,'provider',c.provider,'name',c.name,'revision',c.revision,
 'credentialRevision',c.credential_revision,'state',c.state,'resource',c.resource,'scopes',c.scopes,'expiresAt',c.expires_at)
$$;
CREATE FUNCTION imbalance.m04_grant_json(g imbalance.m04_grants) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',g.id,'organizationId',g.organization_id,'employmentId',g.employment_id,'pinId',g.pin_id,'operation',g.operation,'version',g.version,
 'connectionId',g.connection_id,'connectionRevision',g.connection_revision,'resource',g.resource,'revision',g.revision,'status',g.status)
$$;
CREATE FUNCTION imbalance.m04_approval_json(a imbalance.m04_approvals) RETURNS jsonb LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',a.id,'grantId',a.grant_id,'runId',a.run_id,'operation',a.operation,'version',a.version,'arguments',a.arguments,'digest',a.digest,
 'expiresAt',a.expires_at,'state',CASE WHEN a.expires_at<=clock_timestamp() AND a.state IN('pending','approved') THEN 'expired' ELSE a.state END,'revision',a.revision)
$$;
CREATE FUNCTION imbalance.m04_receipt_json(e imbalance.m04_effects) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',e.id,'runId',e.run_id,'grantId',e.grant_id,'operation',e.operation,'version',e.version,'state',e.state,'units',e.units,
 'reservedUnits',e.reserved_units,'externalReference',e.external_reference,'createdAt',e.created_at)
$$;
-- Owner-only projections. No credential envelope or private provider result.
CREATE FUNCTION imbalance.m04_connections_list(o uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.require_owner(o); RETURN QUERY SELECT imbalance.m04_connection_json(c) FROM imbalance.m04_connections c WHERE organization_id=o ORDER BY id LIMIT 64; END $$;
CREATE FUNCTION imbalance.m04_employment_owner(o uuid,e uuid) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o);
BEGIN IF NOT EXISTS(SELECT 1 FROM imbalance.employments WHERE organization_id=o AND id=e) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF; RETURN a; END $$;
CREATE FUNCTION imbalance.m04_grants_list(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e); RETURN QUERY SELECT imbalance.m04_grant_json(g) FROM imbalance.m04_grants g WHERE organization_id=o AND employment_id=e ORDER BY id LIMIT 128; END $$;
CREATE FUNCTION imbalance.m04_approvals_list(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e); RETURN QUERY SELECT imbalance.m04_approval_json(a) FROM imbalance.m04_approvals a JOIN imbalance.m03_runs r ON r.id=a.run_id WHERE r.organization_id=o AND r.employment_id=e ORDER BY CASE WHEN a.state='pending' AND a.expires_at>clock_timestamp() THEN 0 ELSE 1 END,a.expires_at DESC,a.id LIMIT 128; END $$;
CREATE FUNCTION imbalance.m04_effects_list(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e); RETURN QUERY SELECT imbalance.m04_receipt_json(x) FROM imbalance.m04_effects x JOIN imbalance.m03_runs r ON r.id=x.run_id WHERE r.organization_id=o AND r.employment_id=e ORDER BY x.created_at DESC,x.id LIMIT 128; END $$;
-- Serialize organization management commands. A retry with a different actor, kind
-- or exact arguments cannot reuse the request ID.
CREATE FUNCTION imbalance.m04_prior(o uuid,k uuid,a uuid,kind_arg text,args_arg jsonb) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE c imbalance.m04_commands%ROWTYPE;
BEGIN
 IF k IS NULL OR a IS NULL OR args_arg IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.organizations WHERE id=o FOR UPDATE;
 SELECT * INTO c FROM imbalance.m04_commands WHERE organization_id=o AND request_id=k;
 IF FOUND AND (c.actor_id<>a OR c.kind<>kind_arg OR c.args<>args_arg) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN c.result_id;
END $$;
CREATE FUNCTION imbalance.m04_create_connection(o uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); p uuid; c imbalance.m04_connections%ROWTYPE;
BEGIN
 p:=imbalance.m04_prior(o,k,a,'connection.create',b);
 IF p IS NULL THEN
 IF jsonb_typeof(b)<>'object' OR NOT(b ?& ARRAY['provider','name','resource','scopes']) OR b-ARRAY['provider','name','resource','scopes']<>'{}'::jsonb
 OR jsonb_typeof(b->'provider')<>'string' OR jsonb_typeof(b->'name')<>'string' OR jsonb_typeof(b->'resource')<>'string' OR jsonb_typeof(b->'scopes')<>'array'
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(b->'scopes') x WHERE jsonb_typeof(x)<>'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 256)
 OR (b->>'provider'='github' AND b->>'resource'!~'^[1-9][0-9]{0,19}$') OR (b->>'provider'='tavily' AND b->>'resource'<>'public-web') OR (b->>'provider'='google' AND (b->>'resource'!~'^[A-Za-z0-9][A-Za-z0-9._@+-]*$' OR b->>'resource'='primary' OR position('..' in b->>'resource')>0))
 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m04_connections WHERE organization_id=o)>=64 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m04_connections(organization_id,provider,name,resource,scopes) VALUES(o,b->>'provider',b->>'name',b->>'resource',b->'scopes') RETURNING * INTO c;
 INSERT INTO imbalance.m04_commands VALUES(o,k,a,'connection.create',b,c.id);
 PERFORM imbalance.audit(a,o,NULL,'m04.connection.create',c.id);
 ELSE SELECT * INTO c FROM imbalance.m04_connections WHERE organization_id=o AND id=p; END IF;
 RETURN imbalance.m04_connection_json(c);
END $$;
CREATE FUNCTION imbalance.m04_revoke_connection(o uuid,cid uuid,rev integer,k uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); b jsonb:=jsonb_build_object('id',cid,'revision',rev); p uuid; c imbalance.m04_connections%ROWTYPE;
BEGIN
 p:=imbalance.m04_prior(o,k,a,'connection.revoke',b);
 SELECT * INTO c FROM imbalance.m04_connections WHERE organization_id=o AND id=cid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF p IS NULL THEN
 IF c.revision IS DISTINCT FROM rev OR c.state='revoked' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m04_connections SET state='revoked',revision=revision+1 WHERE id=cid RETURNING * INTO c;
 INSERT INTO imbalance.m04_commands VALUES(o,k,a,'connection.revoke',b,cid);
 PERFORM imbalance.audit(a,o,NULL,'m04.connection.revoke',cid);
 END IF; RETURN imbalance.m04_connection_json(c);
END $$;
CREATE FUNCTION imbalance.m04_create_grant(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); p uuid; g imbalance.m04_grants%ROWTYPE; pin imbalance.m03_execution_pins%ROWTYPE; c imbalance.m04_connections%ROWTYPE; op text;
BEGIN
 p:=imbalance.m04_prior(o,k,a,'grant.create',jsonb_build_object('employment',e,'body',b));
 IF p IS NULL THEN
 op:=b->>'operation';
 IF jsonb_typeof(b)<>'object' OR NOT(b ?& ARRAY['pinId','operation','version','connectionId','connectionRevision','resource']) OR b-ARRAY['pinId','operation','version','connectionId','connectionRevision','resource']<>'{}'::jsonb
 OR imbalance.m04_operation(op) IS NULL OR b->'version'<>'1'::jsonb THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO pin FROM imbalance.m03_execution_pins WHERE organization_id=o AND employment_id=e AND id=(b->>'pinId')::uuid FOR SHARE;
 IF NOT FOUND OR NOT imbalance.m03_pin_current(pin.id) OR NOT pin.grants ? imbalance.m04_operation(op) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF op<>'research.fetch' THEN
 SELECT * INTO c FROM imbalance.m04_connections WHERE organization_id=o AND id=(b->>'connectionId')::uuid FOR SHARE;
 IF NOT FOUND OR c.state='revoked' OR c.revision IS DISTINCT FROM (b->>'connectionRevision')::integer OR c.provider<>imbalance.m04_provider(op) OR c.resource IS DISTINCT FROM b->>'resource' OR (imbalance.m04_scope(op) IS NOT NULL AND NOT c.scopes ? imbalance.m04_scope(op)) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 ELSE IF b->>'resource'<>'public-web' OR b->>'connectionId' IS NOT NULL OR b->>'connectionRevision' IS NOT NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF; END IF;
 IF (SELECT count(*) FROM imbalance.m04_grants WHERE employment_id=e)>=128 OR (SELECT count(*) FROM imbalance.m04_grants WHERE pin_id=pin.id AND status='active')>=64 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m04_grants(organization_id,employment_id,pin_id,operation,version,connection_id,connection_revision,resource)
 VALUES(o,e,pin.id,op,1,c.id,c.revision,b->>'resource') RETURNING * INTO g;
 INSERT INTO imbalance.m04_commands VALUES(o,k,a,'grant.create',jsonb_build_object('employment',e,'body',b),g.id);
 PERFORM imbalance.audit(a,o,NULL,'m04.grant.create',g.id);
 ELSE SELECT * INTO g FROM imbalance.m04_grants WHERE organization_id=o AND employment_id=e AND id=p; END IF;
 RETURN imbalance.m04_grant_json(g);
END $$;
CREATE FUNCTION imbalance.m04_revoke_grant(o uuid,e uuid,gid uuid,rev integer,k uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); b jsonb:=jsonb_build_object('employment',e,'id',gid,'revision',rev); p uuid; g imbalance.m04_grants%ROWTYPE;
BEGIN p:=imbalance.m04_prior(o,k,a,'grant.revoke',b);
 SELECT * INTO g FROM imbalance.m04_grants WHERE organization_id=o AND employment_id=e AND id=gid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF p IS NULL THEN
 IF g.revision IS DISTINCT FROM rev OR g.status<>'active' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m04_grants SET status='revoked',revision=revision+1 WHERE id=gid RETURNING * INTO g;
 INSERT INTO imbalance.m04_commands VALUES(o,k,a,'grant.revoke',b,gid);
 PERFORM imbalance.audit(a,o,NULL,'m04.grant.revoke',gid);
 END IF; RETURN imbalance.m04_grant_json(g);
END $$;
-- Trusted worker resolves only current precise resource grants. No provider
-- connection can become verified via metadata routes or guest frames.
CREATE FUNCTION imbalance.m04_current_grant(r imbalance.m03_runs,gid uuid,op text) RETURNS imbalance.m04_grants LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE g imbalance.m04_grants%ROWTYPE; c imbalance.m04_connections%ROWTYPE;
BEGIN
 SELECT * INTO g FROM imbalance.m04_grants WHERE id=gid AND organization_id=r.organization_id AND employment_id=r.employment_id AND pin_id=r.pin_id FOR SHARE;
 IF NOT FOUND OR g.status<>'active' OR g.operation<>op OR NOT imbalance.m03_pin_current(r.pin_id) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF g.connection_id IS NOT NULL THEN
 SELECT * INTO c FROM imbalance.m04_connections WHERE id=g.connection_id AND organization_id=r.organization_id FOR SHARE;
 IF NOT FOUND OR c.state<>'verified' OR c.revision<>g.connection_revision OR c.provider<>imbalance.m04_provider(op) OR c.resource<>g.resource
 OR (imbalance.m04_scope(op) IS NOT NULL AND NOT c.scopes ? imbalance.m04_scope(op)) OR (c.expires_at IS NOT NULL AND c.expires_at<=clock_timestamp()) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 END IF; RETURN g;
END $$;
CREATE FUNCTION imbalance.m04_discover(rid uuid,f uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; result jsonb;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 SELECT coalesce(jsonb_agg(jsonb_build_object('grantId',g.id,'operation',g.operation,'version',1,'resource',g.resource,'approvalRequired',g.operation IN('email.send','calendar.create')) ORDER BY g.id),'[]'::jsonb)
 INTO result FROM imbalance.m04_grants g LEFT JOIN imbalance.m04_connections c ON c.id=g.connection_id AND c.organization_id=g.organization_id
 WHERE g.organization_id=r.organization_id AND g.employment_id=r.employment_id AND g.pin_id=r.pin_id AND g.status='active'
 AND (g.connection_id IS NULL OR (c.state='verified' AND c.revision=g.connection_revision AND (imbalance.m04_scope(g.operation) IS NULL OR c.scopes ? imbalance.m04_scope(g.operation)) AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp())));
 RETURN jsonb_build_object('capabilities',result);
END $$;
CREATE FUNCTION imbalance.m04_approval_decide(o uuid,e uuid,aid uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE actor uuid:=imbalance.m04_employment_owner(o,e); p uuid; a imbalance.m04_approvals%ROWTYPE; r imbalance.m03_runs%ROWTYPE;
BEGIN
 IF jsonb_typeof(b) IS DISTINCT FROM 'object' OR NOT(b ?& ARRAY['revision','decision','digest']) OR b-ARRAY['revision','decision','digest']<>'{}'::jsonb
 OR jsonb_typeof(b->'revision') IS DISTINCT FROM 'number' OR jsonb_typeof(b->'decision') IS DISTINCT FROM 'string' OR jsonb_typeof(b->'digest') IS DISTINCT FROM 'string'
 OR b->>'decision' NOT IN('approve','deny') OR b->>'digest'!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 p:=imbalance.m04_prior(o,k,actor,'approval.decide',jsonb_build_object('employment',e,'id',aid,'body',b));
 SELECT a0.* INTO a FROM imbalance.m04_approvals a0 JOIN imbalance.m03_runs r0 ON r0.id=a0.run_id WHERE a0.id=aid AND r0.organization_id=o AND r0.employment_id=e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF p IS NULL THEN
 r:=imbalance.m03_locked_run(a.run_id,a.fence,true);
 PERFORM imbalance.m04_current_grant(r,a.grant_id,a.operation);
 SELECT * INTO a FROM imbalance.m04_approvals WHERE id=aid FOR UPDATE;
 IF a.state<>'pending' OR a.expires_at<=clock_timestamp() OR a.revision IS DISTINCT FROM (b->>'revision')::integer OR a.digest IS DISTINCT FROM b->>'digest' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF b->>'decision' NOT IN('approve','deny') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m04_approvals SET state=CASE WHEN b->>'decision'='approve' THEN 'approved' ELSE 'denied' END,revision=revision+1,approver_id=actor WHERE id=aid RETURNING * INTO a;
 INSERT INTO imbalance.m04_commands VALUES(o,k,actor,'approval.decide',jsonb_build_object('employment',e,'id',aid,'body',b),aid);
 PERFORM imbalance.audit(actor,o,NULL,'m04.approval.'||(b->>'decision'),aid);
 END IF; RETURN imbalance.m04_approval_json(a);
END $$;
-- Reserve once in the original M03 effect path. No guest-supplied usage or
-- arbitrary tool name is accepted. The authoritative operation mapping is checked.
CREATE OR REPLACE FUNCTION imbalance.m03_reserve_effect(r_id uuid,f uuid,i integer,kind text,args jsonb,units jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; g imbalance.m04_grants%ROWTYPE; a imbalance.m04_approvals%ROWTYPE; ex imbalance.m04_effects%ROWTYPE; request_hash text; maximum integer; prior_units bigint;
BEGIN
 r:=imbalance.m03_locked_run(r_id,f,true);
 IF i IS NULL OR i NOT BETWEEN 1 AND 512 OR NOT imbalance.m03_json_bounded(args) OR jsonb_typeof(args)<>'object' OR args->>'operation' IS NULL THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF kind IS DISTINCT FROM imbalance.m04_operation(args->>'operation') OR args->'version' IS DISTINCT FROM '1'::jsonb OR NOT(args ?& ARRAY['operation','version','grantId','arguments']) OR args-ARRAY['operation','version','grantId','arguments','approvalId']<>'{}'::jsonb OR jsonb_typeof(args->'grantId') IS DISTINCT FROM 'string' OR jsonb_typeof(args->'arguments') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 g:=imbalance.m04_current_grant(r,(args->>'grantId')::uuid,args->>'operation');
 request_hash:=encode(sha256(convert_to(jsonb_build_array(r.id,f,g.id,g.revision,g.connection_revision,g.operation,g.version,args->'arguments')::text,'UTF8')),'hex');
 SELECT * INTO ex FROM imbalance.m04_effects WHERE run_id=r_id AND ordinal=i;
 IF FOUND THEN IF ex.request_digest<>request_hash OR ex.approval_id IS DISTINCT FROM (args->>'approvalId')::uuid THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; RETURN false; END IF;
 maximum:=CASE WHEN g.operation IN('github.ci','github.logs') THEN 16 WHEN g.operation LIKE 'github.%' THEN 4 WHEN g.operation='research.fetch' THEN 6 ELSE 4 END;
 IF units IS DISTINCT FROM jsonb_build_object('toolCalls',maximum) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT coalesce(sum(coalesce(m04_effects.units,reserved_units)),0) INTO prior_units FROM imbalance.m04_effects WHERE run_id=r.id;
 IF prior_units+maximum>(r.reserved->>'maxToolCalls')::bigint THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF g.operation IN('email.send','calendar.create') THEN
 IF args->>'approvalId' IS NULL THEN
 SELECT * INTO a FROM imbalance.m04_approvals WHERE run_id=r.id AND requested_ordinal=i;
 IF FOUND THEN IF a.digest<>request_hash THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.m04_approvals WHERE run_id=r.id AND grant_id=g.id AND m04_approvals.digest=request_hash) THEN RETURN false; END IF;
 IF (SELECT count(*) FROM imbalance.m04_approvals WHERE run_id=r.id)>=32 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_charge_storage(r,octet_length(args::text));
 INSERT INTO imbalance.m04_approvals(run_id,fence,requested_ordinal,grant_id,grant_revision,operation,version,arguments,digest,expires_at)
 VALUES(r.id,f,i,g.id,g.revision,g.operation,1,args->'arguments',request_hash,least(r.deadline_at,clock_timestamp()+interval '5 minutes'))
 ON CONFLICT(run_id,grant_id,digest) DO NOTHING;
 RETURN false;
 END IF;
 SELECT * INTO a FROM imbalance.m04_approvals WHERE id=(args->>'approvalId')::uuid AND run_id=r.id AND fence=f AND grant_id=g.id AND grant_revision=g.revision AND m04_approvals.digest=request_hash AND operation=g.operation FOR UPDATE;
 IF NOT FOUND OR a.digest<>request_hash OR a.state<>'approved' OR a.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 ELSE IF args->>'approvalId' IS NOT NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF; END IF;
 -- Fixed conservative call ceilings. No billable operations until a separate
 -- provider cost verification gate is configured. Reserve calls across all effects.
 PERFORM imbalance.m03_charge_storage(r,octet_length(args::text)+32768);
 INSERT INTO imbalance.m04_effects(run_id,fence,ordinal,grant_id,grant_revision,operation,version,arguments,request_digest,approval_id,reserved_units)
 VALUES(r.id,f,i,g.id,g.revision,g.operation,1,args->'arguments',request_hash,a.id,maximum);
 IF a.id IS NOT NULL THEN UPDATE imbalance.m04_approvals SET state='consumed',revision=revision+1 WHERE id=a.id; END IF;
 RETURN true;
END $$;
CREATE FUNCTION imbalance.m04_claim_effect(rid uuid,f uuid,i integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; g imbalance.m04_grants%ROWTYPE; x imbalance.m04_effects%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO x FROM imbalance.m04_effects WHERE run_id=rid AND ordinal=i AND fence=f FOR UPDATE;
 IF NOT FOUND OR x.state<>'reserved' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 g:=imbalance.m04_current_grant(r,x.grant_id,x.operation);
 IF g.revision<>x.grant_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 -- Only a public-web operation can be enabled before credential/cost attestation.
 -- Verified connection activation is deliberately unavailable in application deployment.
 IF x.operation<>'research.fetch' THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m04_effects SET state='dispatching',dispatch_at=clock_timestamp() WHERE id=x.id;
 RETURN jsonb_build_object('id',x.id,'operation',x.operation,'resource',g.resource,'arguments',x.arguments,'reservedUnits',x.reserved_units);
END $$;
CREATE FUNCTION imbalance.m04_effect_current(rid uuid,f uuid,i integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; g imbalance.m04_grants%ROWTYPE; x imbalance.m04_effects%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO x FROM imbalance.m04_effects WHERE run_id=rid AND ordinal=i AND fence=f FOR SHARE;
 IF NOT FOUND OR x.state<>'dispatching' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 g:=imbalance.m04_current_grant(r,x.grant_id,x.operation);
 RETURN g.revision=x.grant_revision;
END $$;
CREATE FUNCTION imbalance.m04_delivery_current(rid uuid,f uuid,i integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; g imbalance.m04_grants%ROWTYPE; x imbalance.m04_effects%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO x FROM imbalance.m04_effects WHERE run_id=rid AND ordinal=i AND fence=f;
 IF NOT FOUND OR x.state NOT IN('completed','partial','failed') THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 g:=imbalance.m04_current_grant(r,x.grant_id,x.operation);
 RETURN g.revision=x.grant_revision;
END $$;
CREATE FUNCTION imbalance.m04_effect_status(rid uuid,f uuid,i integer,gid uuid,body jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; x imbalance.m04_effects%ROWTYPE; a imbalance.m04_approvals%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO x FROM imbalance.m04_effects WHERE run_id=rid AND ordinal=i AND fence=f;
 IF FOUND THEN
 IF x.grant_id IS DISTINCT FROM gid OR x.arguments IS DISTINCT FROM body THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m04_current_grant(r,x.grant_id,x.operation);
 RETURN jsonb_build_object('receipt',imbalance.m04_receipt_json(x),'result',x.result); END IF;
 SELECT * INTO a FROM imbalance.m04_approvals WHERE run_id=rid AND grant_id=gid AND arguments=body AND fence=f;
 IF FOUND THEN PERFORM imbalance.m04_current_grant(r,a.grant_id,a.operation); RETURN jsonb_build_object('approval',imbalance.m04_approval_json(a)); END IF;
 RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001';
END $$;
CREATE OR REPLACE FUNCTION imbalance.m03_settle_effect(r_id uuid,f uuid,i integer,outcome text,used jsonb,proof text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; x imbalance.m04_effects%ROWTYPE; p jsonb; u integer;
BEGIN r:=imbalance.m03_locked_run(r_id,f,false);
 SELECT * INTO x FROM imbalance.m04_effects WHERE run_id=r_id AND ordinal=i AND fence=f FOR UPDATE;
 IF NOT FOUND OR x.state<>'dispatching' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF outcome IS NULL OR outcome NOT IN('completed','partial','failed','unknown') OR proof IS NULL OR octet_length(proof)>32768 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 p:=proof::jsonb;
 IF NOT imbalance.m03_json_bounded(p) OR jsonb_typeof(p)<>'object' OR p-ARRAY['result','externalReference']<>'{}'::jsonb OR NOT(p ?& ARRAY['result','externalReference']) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF (outcome IN('unknown','failed') AND (p->'result' IS DISTINCT FROM 'null'::jsonb OR p->'externalReference' IS DISTINCT FROM 'null'::jsonb)) OR (outcome IN('completed','partial') AND jsonb_typeof(p->'result') IS DISTINCT FROM 'object') OR jsonb_typeof(p->'externalReference') NOT IN('null','string') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF outcome='unknown' THEN IF used IS NOT NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF; u:=NULL;
 ELSE u:=(used->>'toolCalls')::integer; IF u IS NULL OR u<1 OR u>x.reserved_units OR used<>jsonb_build_object('toolCalls',u) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF; END IF;
 UPDATE imbalance.m04_effects SET state=outcome,units=u,result=p->'result',external_reference=p->>'externalReference',result_digest=encode(sha256(convert_to(p::text,'UTF8')),'hex'),settled_at=clock_timestamp() WHERE id=x.id;
 RETURN true;
END $$;
-- An unresolved dispatch cannot be cleared/refunded by run finalization or
-- lease recovery. Keep original M03 accounting and strengthen at the row boundary.
CREATE FUNCTION imbalance.m04_guard_finish() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE consumed bigint;
BEGIN
 IF OLD.state='running' AND NEW.state<>'running' THEN
 IF EXISTS(SELECT 1 FROM imbalance.m04_effects WHERE run_id=OLD.id AND state IN('reserved','dispatching','unknown')) THEN
 NEW.state:='reconciliation_required';NEW.usage:=NULL;
 ELSIF NEW.usage IS NOT NULL THEN
 SELECT coalesce(sum(units),0) INTO consumed FROM imbalance.m04_effects WHERE run_id=OLD.id;
 IF (NEW.usage->>'maxToolCalls')::bigint<consumed THEN NEW.state:='reconciliation_required';NEW.usage:=NULL; END IF;
 END IF; END IF; RETURN NEW;
END $$;
CREATE TRIGGER m04_guard_finish BEFORE UPDATE ON imbalance.m03_runs FOR EACH ROW EXECUTE FUNCTION imbalance.m04_guard_finish();
CREATE FUNCTION imbalance.m04_guard_task_finish() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN IF EXISTS(SELECT 1 FROM imbalance.m03_runs WHERE task_id=NEW.id AND state='reconciliation_required') THEN NEW.state:='reconciliation_required'; END IF; RETURN NEW; END $$;
CREATE TRIGGER m04_guard_task_finish BEFORE UPDATE ON imbalance.m03_tasks FOR EACH ROW EXECUTE FUNCTION imbalance.m04_guard_task_finish();
-- Explicit role allowlists; private helpers and all tables denied.
DO $$DECLARE s record; BEGIN FOR s IN SELECT p.oid::regprocedure AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND p.proname LIKE 'm04_%' LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,imbalance_app,imbalance_worker',s.fn); END LOOP; END $$;
GRANT EXECUTE ON FUNCTION imbalance.m04_connections_list(uuid),imbalance.m04_create_connection(uuid,uuid,jsonb),imbalance.m04_revoke_connection(uuid,uuid,integer,uuid),
 imbalance.m04_grants_list(uuid,uuid),imbalance.m04_create_grant(uuid,uuid,uuid,jsonb),imbalance.m04_revoke_grant(uuid,uuid,uuid,integer,uuid),
 imbalance.m04_approvals_list(uuid,uuid),imbalance.m04_approval_decide(uuid,uuid,uuid,uuid,jsonb),imbalance.m04_effects_list(uuid,uuid) TO imbalance_app;
GRANT EXECUTE ON FUNCTION imbalance.m04_discover(uuid,uuid),imbalance.m04_claim_effect(uuid,uuid,integer),imbalance.m04_effect_current(uuid,uuid,integer),imbalance.m04_delivery_current(uuid,uuid,integer),imbalance.m04_effect_status(uuid,uuid,integer,uuid,jsonb) TO imbalance_worker;
