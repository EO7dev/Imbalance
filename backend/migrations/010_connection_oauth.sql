-- M04b durable owner-authorized Google OAuth state and refresh holds.
-- No real token exchange occurs inside PostgreSQL or through guest frames.
SET LOCAL search_path=pg_catalog,imbalance;
CREATE TABLE imbalance.m04_oauth_states(
 state_digest text PRIMARY KEY CHECK(state_digest~'^[a-f0-9]{64}$'),
 organization_id uuid NOT NULL,connection_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES imbalance.users(id),
 connection_revision integer NOT NULL CHECK(connection_revision>0),
 encrypted_state jsonb NOT NULL CHECK(jsonb_typeof(encrypted_state)='object' AND octet_length(encrypted_state::text)<=32768),
 expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 consumed_at timestamptz,status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','consumed','completed','failed','unknown')),
 FOREIGN KEY(connection_id,organization_id) REFERENCES imbalance.m04_connections(id,organization_id)
);
CREATE UNIQUE INDEX m04_oauth_one_inflight ON imbalance.m04_oauth_states(connection_id) WHERE status IN('pending','consumed','unknown');
CREATE TABLE imbalance.m04_refresh_holds(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,connection_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES imbalance.users(id),
 connection_revision integer NOT NULL,credential_revision integer NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL DEFAULT 'claimed' CHECK(status IN('claimed','completed','failed','unknown')),
 FOREIGN KEY(connection_id,organization_id) REFERENCES imbalance.m04_connections(id,organization_id)
);
CREATE UNIQUE INDEX m04_refresh_one_inflight ON imbalance.m04_refresh_holds(connection_id) WHERE status IN('claimed','unknown');
ALTER TABLE imbalance.m04_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.m04_refresh_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.m04_oauth_states,imbalance.m04_refresh_holds FROM PUBLIC,imbalance_app,imbalance_worker;
CREATE FUNCTION imbalance.m04_oauth_connection(o uuid,cid uuid,rev integer) RETURNS imbalance.m04_connections
LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE c imbalance.m04_connections%ROWTYPE;
BEGIN
 PERFORM imbalance.require_owner(o);
 SELECT * INTO c FROM imbalance.m04_connections WHERE organization_id=o AND id=cid AND provider='google' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF c.revision IS DISTINCT FROM rev OR c.state='revoked' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 RETURN c;
END $$;
CREATE FUNCTION imbalance.m04_oauth_inspect(o uuid,cid uuid,rev integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN RETURN imbalance.m04_connection_json(imbalance.m04_oauth_connection(o,cid,rev)); END $$;
CREATE FUNCTION imbalance.m04_oauth_store(o uuid,cid uuid,rev integer,b jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); c imbalance.m04_connections%ROWTYPE; exp timestamptz; dig text;
BEGIN c:=imbalance.m04_oauth_connection(o,cid,rev);
 IF c.state<>'unverified' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF jsonb_typeof(b) IS DISTINCT FROM 'object' OR NOT(b ?& ARRAY['stateDigest','encryptedState','expiresAt']) OR b-ARRAY['stateDigest','encryptedState','expiresAt']<>'{}'::jsonb OR jsonb_typeof(b->'encryptedState') IS DISTINCT FROM 'object'
 OR jsonb_typeof(b->'stateDigest') IS DISTINCT FROM 'string' OR jsonb_typeof(b->'expiresAt') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 exp:=(b->>'expiresAt')::timestamptz;dig:=b->>'stateDigest';
 IF exp<=clock_timestamp() OR exp>clock_timestamp()+interval '5 minutes' OR dig!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 -- Unconsumed expired requests can be replaced. Consumed/unknown exchanges
 -- cannot be repeated; revoke and explicitly make a new connection instead.
 UPDATE imbalance.m04_oauth_states SET status='failed' WHERE connection_id=cid AND status='pending' AND expires_at<=clock_timestamp();
 IF (SELECT count(*) FROM imbalance.m04_oauth_states WHERE connection_id=cid)>=16 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m04_oauth_states(state_digest,organization_id,connection_id,actor_id,connection_revision,encrypted_state,expires_at)
 VALUES(dig,o,cid,a,rev,b->'encryptedState',exp);
 RETURN true;
END $$;
CREATE FUNCTION imbalance.m04_oauth_consume(o uuid,cid uuid,rev integer,dig text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); c imbalance.m04_connections%ROWTYPE; s imbalance.m04_oauth_states%ROWTYPE;
BEGIN c:=imbalance.m04_oauth_connection(o,cid,rev);
 IF c.state<>'unverified' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m04_oauth_states SET status='consumed',consumed_at=clock_timestamp()
 WHERE state_digest=dig AND organization_id=o AND connection_id=cid AND actor_id=a AND connection_revision=rev AND status='pending' AND expires_at>clock_timestamp()
 RETURNING * INTO s;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN jsonb_build_object('connection',imbalance.m04_connection_json(c),'encryptedState',s.encrypted_state,'expiresAt',s.expires_at,'consumedAt',s.consumed_at);
END $$;
CREATE FUNCTION imbalance.m04_oauth_credential(c imbalance.m04_connections,b jsonb) RETURNS imbalance.m04_connections LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE n imbalance.m04_connections%ROWTYPE; exp timestamptz;
BEGIN
 IF jsonb_typeof(b) IS DISTINCT FROM 'object' OR NOT(b ?& ARRAY['encryptedCredential','credentialRevision','accountId','accountEmail','expiresAt'])
 OR b-ARRAY['encryptedCredential','credentialRevision','accountId','accountEmail','expiresAt']<>'{}'::jsonb
 OR jsonb_typeof(b->'encryptedCredential') IS DISTINCT FROM 'object' OR jsonb_typeof(b->'credentialRevision') IS DISTINCT FROM 'number'
 OR jsonb_typeof(b->'accountId') IS DISTINCT FROM 'string' OR jsonb_typeof(b->'accountEmail') IS DISTINCT FROM 'string' OR jsonb_typeof(b->'expiresAt') IS DISTINCT FROM 'string'
 OR (b->>'credentialRevision')::integer IS DISTINCT FROM c.credential_revision+1
 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 exp:=(b->>'expiresAt')::timestamptz;
 IF exp<=clock_timestamp() OR exp>clock_timestamp()+interval '2 hours' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 -- Credential metadata is not a provider-authentication proof by itself.
 -- Trusted service validates identity/scopes and envelope before calling.
 INSERT INTO imbalance.m04_connection_secrets(connection_id,organization_id,revision,envelope) VALUES(c.id,c.organization_id,c.credential_revision+1,b->'encryptedCredential');
 UPDATE imbalance.m04_connections SET credential_revision=credential_revision+1,state='verified',revision=revision+1,expires_at=exp WHERE id=c.id RETURNING * INTO n;
 RETURN n;
END $$;
CREATE FUNCTION imbalance.m04_oauth_finish(o uuid,cid uuid,rev integer,dig text,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); c imbalance.m04_connections%ROWTYPE; s imbalance.m04_oauth_states%ROWTYPE;
BEGIN c:=imbalance.m04_oauth_connection(o,cid,rev);
 IF c.state<>'unverified' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO s FROM imbalance.m04_oauth_states WHERE state_digest=dig AND organization_id=o AND connection_id=cid AND actor_id=a AND connection_revision=rev AND status='consumed' FOR UPDATE;
 IF NOT FOUND OR s.consumed_at IS NULL OR s.consumed_at<clock_timestamp()-interval '1 minute' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 c:=imbalance.m04_oauth_credential(c,b);
 UPDATE imbalance.m04_oauth_states SET status='completed' WHERE state_digest=dig;
 PERFORM imbalance.audit(a,o,NULL,'m04.connection.oauth_verified',cid);
 RETURN imbalance.m04_connection_json(c);
END $$;
CREATE FUNCTION imbalance.m04_oauth_fail(o uuid,cid uuid,rev integer,dig text,outcome text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o);
BEGIN
 IF outcome IS NULL OR outcome NOT IN('failed','unknown') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m04_oauth_states SET status=outcome WHERE organization_id=o AND connection_id=cid AND connection_revision=rev AND actor_id=a AND state_digest=dig AND status='consumed';
 RETURN FOUND;
END $$;
CREATE FUNCTION imbalance.m04_refresh_claim(o uuid,cid uuid,rev integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); c imbalance.m04_connections%ROWTYPE; h uuid; enc jsonb;
BEGIN c:=imbalance.m04_oauth_connection(o,cid,rev);
 IF c.state<>'verified' OR c.credential_revision<1 THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 SELECT envelope INTO enc FROM imbalance.m04_connection_secrets WHERE connection_id=cid AND organization_id=o AND revision=c.credential_revision;
 IF NOT FOUND THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.m04_refresh_holds WHERE connection_id=cid AND status IN('claimed','unknown')) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m04_refresh_holds(organization_id,connection_id,actor_id,connection_revision,credential_revision)
 VALUES(o,cid,a,rev,c.credential_revision) RETURNING id INTO h;
 RETURN jsonb_build_object('refreshId',h,'connection',imbalance.m04_connection_json(c),'encryptedCredential',enc);
END $$;
CREATE FUNCTION imbalance.m04_refresh_finish(o uuid,cid uuid,rev integer,hid uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); c imbalance.m04_connections%ROWTYPE; h imbalance.m04_refresh_holds%ROWTYPE;
BEGIN c:=imbalance.m04_oauth_connection(o,cid,rev);
 SELECT * INTO h FROM imbalance.m04_refresh_holds WHERE id=hid AND organization_id=o AND connection_id=cid AND actor_id=a AND connection_revision=rev AND credential_revision=c.credential_revision AND status='claimed' FOR UPDATE;
 IF NOT FOUND OR c.state<>'verified' OR h.created_at<clock_timestamp()-interval '1 minute' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 c:=imbalance.m04_oauth_credential(c,b);
 UPDATE imbalance.m04_refresh_holds SET status='completed' WHERE id=hid;
 PERFORM imbalance.audit(a,o,NULL,'m04.connection.oauth_refreshed',cid);
 RETURN imbalance.m04_connection_json(c);
END $$;
CREATE FUNCTION imbalance.m04_refresh_fail(o uuid,cid uuid,rev integer,hid uuid,outcome text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); c imbalance.m04_connections%ROWTYPE;
BEGIN
 IF outcome IS NULL OR outcome NOT IN('failed','unknown') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO c FROM imbalance.m04_connections WHERE organization_id=o AND id=cid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m04_refresh_holds SET status=outcome WHERE id=hid AND organization_id=o AND connection_id=cid AND actor_id=a AND connection_revision=rev AND status='claimed';
 IF NOT FOUND THEN RETURN false; END IF;
 IF outcome='failed' AND c.state='verified' AND c.revision=rev THEN UPDATE imbalance.m04_connections SET state='unverified',revision=revision+1,expires_at=NULL WHERE id=cid; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION imbalance.m04_oauth_connection(uuid,uuid,integer),imbalance.m04_oauth_credential(imbalance.m04_connections,jsonb),
 imbalance.m04_oauth_inspect(uuid,uuid,integer),imbalance.m04_oauth_store(uuid,uuid,integer,jsonb),imbalance.m04_oauth_consume(uuid,uuid,integer,text),imbalance.m04_oauth_finish(uuid,uuid,integer,text,jsonb),imbalance.m04_oauth_fail(uuid,uuid,integer,text,text),
 imbalance.m04_refresh_claim(uuid,uuid,integer),imbalance.m04_refresh_finish(uuid,uuid,integer,uuid,jsonb),imbalance.m04_refresh_fail(uuid,uuid,integer,uuid,text)
 FROM PUBLIC,imbalance_app,imbalance_worker;
GRANT EXECUTE ON FUNCTION imbalance.m04_oauth_inspect(uuid,uuid,integer),imbalance.m04_oauth_store(uuid,uuid,integer,jsonb),imbalance.m04_oauth_consume(uuid,uuid,integer,text),imbalance.m04_oauth_finish(uuid,uuid,integer,text,jsonb),imbalance.m04_oauth_fail(uuid,uuid,integer,text,text),
 imbalance.m04_refresh_claim(uuid,uuid,integer),imbalance.m04_refresh_finish(uuid,uuid,integer,uuid,jsonb),imbalance.m04_refresh_fail(uuid,uuid,integer,uuid,text) TO imbalance_app;

-- All privileged dispatch remains inside the M03 fenced worker path. A
-- connection refresh in progress or uncertain denies new dispatch/readback.
CREATE OR REPLACE FUNCTION imbalance.m04_current_grant(r imbalance.m03_runs,gid uuid,op text) RETURNS imbalance.m04_grants LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE g imbalance.m04_grants%ROWTYPE; c imbalance.m04_connections%ROWTYPE;
BEGIN
 SELECT * INTO g FROM imbalance.m04_grants WHERE id=gid AND organization_id=r.organization_id AND employment_id=r.employment_id AND pin_id=r.pin_id FOR SHARE;
 IF NOT FOUND OR g.status<>'active' OR g.operation<>op OR NOT imbalance.m03_pin_current(r.pin_id) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF g.connection_id IS NOT NULL THEN
 SELECT * INTO c FROM imbalance.m04_connections WHERE id=g.connection_id AND organization_id=r.organization_id FOR SHARE;
 IF NOT FOUND OR c.state<>'verified' OR c.revision<>g.connection_revision OR c.provider<>imbalance.m04_provider(op) OR c.resource<>g.resource
 OR (imbalance.m04_scope(op) IS NOT NULL AND NOT c.scopes ? imbalance.m04_scope(op))
 OR (c.expires_at IS NOT NULL AND c.expires_at<=clock_timestamp())
 OR EXISTS(SELECT 1 FROM imbalance.m04_refresh_holds WHERE connection_id=c.id AND status IN('claimed','unknown'))
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 END IF; RETURN g;
END $$;
CREATE FUNCTION imbalance.m04_check_consumed_approval(r imbalance.m03_runs,x imbalance.m04_effects) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF x.operation IN('email.send','calendar.create') AND NOT EXISTS(
 SELECT 1 FROM imbalance.m04_approvals a JOIN imbalance.organizations o ON o.id=r.organization_id AND o.owner_id=a.approver_id
 WHERE a.id=x.approval_id AND a.run_id=r.id AND a.fence=r.fence AND a.grant_id=x.grant_id AND a.grant_revision=x.grant_revision
 AND a.operation=x.operation AND a.version=x.version AND a.digest=x.request_digest AND a.arguments=x.arguments AND a.state='consumed' AND a.expires_at>clock_timestamp())
 THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
END $$;
REVOKE ALL ON FUNCTION imbalance.m04_check_consumed_approval(imbalance.m03_runs,imbalance.m04_effects) FROM PUBLIC,imbalance_app,imbalance_worker;
CREATE OR REPLACE FUNCTION imbalance.m04_claim_effect(rid uuid,f uuid,i integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; g imbalance.m04_grants%ROWTYPE; x imbalance.m04_effects%ROWTYPE; c imbalance.m04_connections%ROWTYPE; enc jsonb; private_connection jsonb;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 IF NOT r.provision_started OR r.sandbox_id IS NULL THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 SELECT * INTO x FROM imbalance.m04_effects WHERE run_id=rid AND ordinal=i AND fence=f FOR UPDATE;
 IF NOT FOUND OR x.state<>'reserved' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 g:=imbalance.m04_current_grant(r,x.grant_id,x.operation);
 IF g.revision<>x.grant_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m04_check_consumed_approval(r,x);
 IF g.connection_id IS NOT NULL THEN
 SELECT * INTO c FROM imbalance.m04_connections WHERE id=g.connection_id AND organization_id=r.organization_id FOR SHARE;
 SELECT envelope INTO enc FROM imbalance.m04_connection_secrets WHERE connection_id=c.id AND organization_id=r.organization_id AND revision=c.credential_revision;
 IF NOT FOUND OR enc IS NULL THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 -- No plaintext. This private envelope is reachable only once, through a
 -- committed effect whose current authority and exact pin were checked.
 private_connection:=jsonb_build_object('metadata',imbalance.m04_connection_json(c),'envelope',enc);
 END IF;
 UPDATE imbalance.m04_effects SET state='dispatching',dispatch_at=clock_timestamp() WHERE id=x.id;
 RETURN jsonb_build_object('id',x.id,'operation',x.operation,'resource',g.resource,'arguments',x.arguments,'reservedUnits',x.reserved_units,'connection',private_connection);
END $$;

CREATE OR REPLACE FUNCTION imbalance.m04_discover(rid uuid,f uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; result jsonb;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 SELECT coalesce(jsonb_agg(jsonb_build_object('grantId',g.id,'operation',g.operation,'version',1,'resource',g.resource,'approvalRequired',g.operation IN('email.send','calendar.create')) ORDER BY g.id),'[]'::jsonb)
 INTO result FROM imbalance.m04_grants g LEFT JOIN imbalance.m04_connections c ON c.id=g.connection_id AND c.organization_id=g.organization_id
 WHERE g.organization_id=r.organization_id AND g.employment_id=r.employment_id AND g.pin_id=r.pin_id AND g.status='active'
 AND (g.connection_id IS NULL OR (c.state='verified' AND c.revision=g.connection_revision AND (imbalance.m04_scope(g.operation) IS NULL OR c.scopes ? imbalance.m04_scope(g.operation))
 AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp()) AND NOT EXISTS(SELECT 1 FROM imbalance.m04_refresh_holds h WHERE h.connection_id=c.id AND h.status IN('claimed','unknown'))
 AND EXISTS(SELECT 1 FROM imbalance.m04_connection_secrets s WHERE s.connection_id=c.id AND s.organization_id=c.organization_id AND s.revision=c.credential_revision)));
 RETURN jsonb_build_object('capabilities',result);
END $$;

CREATE OR REPLACE FUNCTION imbalance.m04_effect_current(rid uuid,f uuid,i integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; g imbalance.m04_grants%ROWTYPE; x imbalance.m04_effects%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO x FROM imbalance.m04_effects WHERE run_id=rid AND ordinal=i AND fence=f FOR SHARE;
 IF NOT FOUND OR x.state<>'dispatching' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 g:=imbalance.m04_current_grant(r,x.grant_id,x.operation);
 PERFORM imbalance.m04_check_consumed_approval(r,x);
 RETURN g.revision=x.grant_revision;
END $$;
