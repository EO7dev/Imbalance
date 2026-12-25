-- M01: run as the migration/table owner, never as imbalance_app.
CREATE SCHEMA imbalance;
REVOKE ALL ON SCHEMA imbalance FROM PUBLIC;
SET LOCAL search_path TO pg_catalog, imbalance;
CREATE TABLE imbalance.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), issuer text NOT NULL CHECK (length(issuer) BETWEEN 1 AND 2048), subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(issuer,subject)
);
CREATE TABLE imbalance.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES imbalance.users(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
  request_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(owner_id,request_id)
);
-- Owner is derived solely from organizations.owner_id; memberships are read-only collaborators.
CREATE TABLE imbalance.memberships (
  organization_id uuid NOT NULL REFERENCES imbalance.organizations(id), user_id uuid NOT NULL REFERENCES imbalance.users(id),
  status text NOT NULL CHECK(status IN ('active','revoked')), PRIMARY KEY(organization_id,user_id)
);
CREATE TABLE imbalance.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), creator_id uuid NOT NULL REFERENCES imbalance.users(id),
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100 AND name=btrim(name) AND name !~ '[[:cntrl:]]'),
  request_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(creator_id,request_id), UNIQUE(id,creator_id)
);
CREATE TABLE imbalance.hiring_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), agent_id uuid NOT NULL, creator_id uuid NOT NULL,
  organization_id uuid NOT NULL REFERENCES imbalance.organizations(id), agent_name text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','revoked')),
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '7 days'), request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(agent_id,creator_id) REFERENCES imbalance.agents(id,creator_id),
  UNIQUE(creator_id,request_id), UNIQUE(id,agent_id,organization_id)
);
CREATE TABLE imbalance.employments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), agent_id uuid NOT NULL, organization_id uuid NOT NULL REFERENCES imbalance.organizations(id),
  invite_id uuid NOT NULL UNIQUE, agent_name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','terminated')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0), created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,organization_id), FOREIGN KEY(invite_id,agent_id,organization_id) REFERENCES imbalance.hiring_invites(id,agent_id,organization_id)
);
-- A suspended employment still occupies its slot. No per-agent cap.
CREATE UNIQUE INDEX one_live_employment_per_org ON imbalance.employments(organization_id) WHERE status IN ('active','suspended');
CREATE TABLE imbalance.deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employment_id uuid NOT NULL UNIQUE, organization_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'draft' CHECK(state='draft'), created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id)
);
CREATE TABLE imbalance.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id uuid NOT NULL REFERENCES imbalance.users(id),
  organization_id uuid REFERENCES imbalance.organizations(id), creator_id uuid REFERENCES imbalance.users(id),
  event_type text NOT NULL, target_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((organization_id IS NULL) <> (creator_id IS NULL))
);
CREATE INDEX memberships_user ON imbalance.memberships(user_id,organization_id) WHERE status='active';
CREATE INDEX invites_org ON imbalance.hiring_invites(organization_id,created_at);
CREATE INDEX invites_creator ON imbalance.hiring_invites(creator_id,created_at);
CREATE INDEX audit_org ON imbalance.audit_events(organization_id,id);
CREATE INDEX audit_creator ON imbalance.audit_events(creator_id,id);

-- Claims are set locally by the API after access-token verification. This role is
-- not a user-facing SQL credential: RLS protects accidental unscoped queries,
-- not a compromised API process that can forge session context.
CREATE FUNCTION imbalance.actor_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,imbalance AS $$
  SELECT id FROM imbalance.users WHERE issuer=current_setting('imbalance.issuer',true) AND subject=current_setting('imbalance.subject',true)
$$;
CREATE FUNCTION imbalance.is_owner(p_org uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,imbalance AS $$ SELECT EXISTS(SELECT 1 FROM imbalance.organizations WHERE id=p_org AND owner_id=imbalance.actor_id()) $$;
CREATE FUNCTION imbalance.is_member(p_org uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,imbalance AS $$ SELECT imbalance.is_owner(p_org) OR EXISTS(SELECT 1 FROM imbalance.memberships WHERE organization_id=p_org AND user_id=imbalance.actor_id() AND status='active') $$;
CREATE FUNCTION imbalance.require_actor() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,imbalance AS $$ DECLARE a uuid:=imbalance.actor_id(); BEGIN IF a IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE='P0001'; END IF; RETURN a; END $$;
CREATE FUNCTION imbalance.require_owner(p_org uuid) RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,imbalance AS $$ DECLARE a uuid:=imbalance.require_actor(); BEGIN IF NOT imbalance.is_owner(p_org) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF; RETURN a; END $$;
CREATE FUNCTION imbalance.audit(p_actor uuid,p_org uuid,p_creator uuid,p_type text,p_target uuid) RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,imbalance AS $$ INSERT INTO imbalance.audit_events(actor_id,organization_id,creator_id,event_type,target_id) VALUES(p_actor,p_org,p_creator,p_type,p_target) $$;

ALTER TABLE imbalance.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.hiring_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.employments ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.deployments ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.audit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_self ON imbalance.users FOR SELECT USING(id=imbalance.actor_id());
CREATE POLICY organizations_member ON imbalance.organizations FOR SELECT USING(imbalance.is_member(id));
CREATE POLICY memberships_scope ON imbalance.memberships FOR SELECT USING(imbalance.is_owner(organization_id) OR (user_id=imbalance.actor_id() AND status='active'));
CREATE POLICY agents_creator ON imbalance.agents FOR SELECT USING(creator_id=imbalance.actor_id());
CREATE POLICY invites_scope ON imbalance.hiring_invites FOR SELECT USING(creator_id=imbalance.actor_id() OR imbalance.is_owner(organization_id));
CREATE POLICY employments_scope ON imbalance.employments FOR SELECT USING(imbalance.is_member(organization_id));
CREATE POLICY deployments_scope ON imbalance.deployments FOR SELECT USING(imbalance.is_member(organization_id));
CREATE POLICY audit_scope ON imbalance.audit_events FOR SELECT USING(creator_id=imbalance.actor_id() OR imbalance.is_owner(organization_id));

-- All writes are explicitly granted, narrow, transactional functions. No raw DML
-- grants to the application. SECURITY DEFINER uses a fixed search path and no
-- dynamic SQL. Functions must not accept a caller-provided actor identity.
CREATE FUNCTION imbalance.register_actor() RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE i text:=current_setting('imbalance.issuer',true); s text:=current_setting('imbalance.subject',true); a uuid;
BEGIN
 IF i IS NULL OR length(i) NOT BETWEEN 1 AND 2048 OR s IS NULL OR length(s) NOT BETWEEN 1 AND 255 THEN RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.users(issuer,subject) VALUES(i,s) ON CONFLICT(issuer,subject) DO NOTHING;
 SELECT id INTO a FROM imbalance.users WHERE issuer=i AND subject=s;
 RETURN a;
END $$;
CREATE FUNCTION imbalance.create_organization(p_name text,p_request uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.organizations%ROWTYPE;
BEGIN
 INSERT INTO imbalance.organizations(owner_id,name,request_id) VALUES(a,p_name,p_request) ON CONFLICT(owner_id,request_id) DO NOTHING RETURNING * INTO r;
 IF FOUND THEN PERFORM imbalance.audit(a,r.id,NULL,'organization.created',r.id); ELSE
 SELECT * INTO r FROM imbalance.organizations WHERE owner_id=a AND request_id=p_request;
 IF r.name IS DISTINCT FROM p_name THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; END IF;
 RETURN r.id;
END $$;
CREATE FUNCTION imbalance.set_member(p_org uuid,p_user uuid,p_status text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); old_status text;
BEGIN
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 IF p_user=a OR p_status NOT IN ('active','revoked') OR NOT EXISTS(SELECT 1 FROM imbalance.users WHERE id=p_user) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT status INTO old_status FROM imbalance.memberships WHERE organization_id=p_org AND user_id=p_user;
 IF old_status IS NOT DISTINCT FROM p_status THEN RETURN; END IF;
 IF old_status IS NULL AND p_status='revoked' THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.memberships(organization_id,user_id,status) VALUES(p_org,p_user,p_status) ON CONFLICT(organization_id,user_id) DO UPDATE SET status=EXCLUDED.status;
 PERFORM imbalance.audit(a,p_org,NULL,'membership.'||p_status,p_user);
END $$;
CREATE FUNCTION imbalance.create_agent(p_name text,p_request uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.agents%ROWTYPE;
BEGIN
 INSERT INTO imbalance.agents(creator_id,name,request_id) VALUES(a,p_name,p_request) ON CONFLICT(creator_id,request_id) DO NOTHING RETURNING * INTO r;
 IF FOUND THEN PERFORM imbalance.audit(a,NULL,a,'agent.created',r.id); ELSE
 SELECT * INTO r FROM imbalance.agents WHERE creator_id=a AND request_id=p_request;
 IF r.name IS DISTINCT FROM p_name THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; END IF;
 RETURN r.id;
END $$;
CREATE FUNCTION imbalance.offer_employment(p_agent uuid,p_org uuid,p_request uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); n text; r imbalance.hiring_invites%ROWTYPE;
BEGIN
 SELECT name INTO n FROM imbalance.agents WHERE id=p_agent AND creator_id=a;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 -- A target ID must be supplied by the prospective employer; no directory lookup.
 IF NOT EXISTS(SELECT 1 FROM imbalance.organizations WHERE id=p_org) THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.hiring_invites(agent_id,creator_id,organization_id,agent_name,request_id) VALUES(p_agent,a,p_org,n,p_request) ON CONFLICT(creator_id,request_id) DO NOTHING RETURNING * INTO r;
 IF FOUND THEN PERFORM imbalance.audit(a,NULL,a,'invite.created',r.id); ELSE
 SELECT * INTO r FROM imbalance.hiring_invites WHERE creator_id=a AND request_id=p_request;
 IF r.agent_id IS DISTINCT FROM p_agent OR r.organization_id IS DISTINCT FROM p_org THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; END IF;
 RETURN r.id;
END $$;
CREATE FUNCTION imbalance.revoke_invite(p_invite uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); r imbalance.hiring_invites%ROWTYPE;
BEGIN
 SELECT * INTO r FROM imbalance.hiring_invites WHERE id=p_invite AND creator_id=a FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF r.status='revoked' THEN RETURN; END IF;
 IF r.status<>'pending' THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.hiring_invites SET status='revoked' WHERE id=r.id;
 PERFORM imbalance.audit(a,NULL,a,'invite.revoked',r.id);
END $$;
CREATE FUNCTION imbalance.accept_invite(p_invite uuid,p_org uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); r imbalance.hiring_invites%ROWTYPE; e uuid;
BEGIN
 -- Lock order for all employment mutations: org first, then invite/employment.
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO r FROM imbalance.hiring_invites WHERE id=p_invite AND organization_id=p_org FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF r.status='accepted' THEN SELECT id INTO e FROM imbalance.employments WHERE invite_id=r.id; RETURN e; END IF;
 IF r.status<>'pending' OR r.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.employments WHERE organization_id=p_org AND status IN ('active','suspended')) THEN RAISE EXCEPTION 'PILOT_LIMIT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.employments(agent_id,organization_id,invite_id,agent_name) VALUES(r.agent_id,p_org,r.id,r.agent_name) RETURNING id INTO e;
 INSERT INTO imbalance.deployments(employment_id,organization_id) VALUES(e,p_org);
 UPDATE imbalance.hiring_invites SET status='accepted' WHERE id=r.id;
 PERFORM imbalance.audit(a,p_org,NULL,'employment.created',e);
 RETURN e;
END $$;
CREATE FUNCTION imbalance.transition_employment(p_org uuid,p_emp uuid,p_status text,p_revision integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); r imbalance.employments%ROWTYPE;
BEGIN
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO r FROM imbalance.employments WHERE id=p_emp AND organization_id=p_org FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF r.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF p_status IS NULL OR NOT ((r.status='active' AND p_status IN ('suspended','terminated')) OR (r.status='suspended' AND p_status IN ('active','terminated'))) THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.employments SET status=p_status,revision=revision+1 WHERE id=p_emp;
 PERFORM imbalance.audit(a,p_org,NULL,'employment.'||p_status,p_emp);
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA imbalance FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA imbalance FROM PUBLIC;
GRANT USAGE ON SCHEMA imbalance TO imbalance_app;
GRANT SELECT ON ALL TABLES IN SCHEMA imbalance TO imbalance_app;
GRANT EXECUTE ON FUNCTION imbalance.actor_id(),imbalance.is_owner(uuid),imbalance.is_member(uuid),imbalance.register_actor(),imbalance.create_organization(text,uuid),imbalance.set_member(uuid,uuid,text),imbalance.create_agent(text,uuid),imbalance.offer_employment(uuid,uuid,uuid),imbalance.revoke_invite(uuid),imbalance.accept_invite(uuid,uuid),imbalance.transition_employment(uuid,uuid,text,integer) TO imbalance_app;
