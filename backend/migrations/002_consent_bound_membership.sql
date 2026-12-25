-- M01 contract revision 2: targeted consent and revision-bound collaborator grants.
-- No changes to applied 001. Existing membership and invitation IDs are preserved.
ALTER TABLE imbalance.memberships ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);

CREATE TABLE imbalance.offer_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer_id uuid NOT NULL REFERENCES imbalance.users(id),
  organization_id uuid NOT NULL REFERENCES imbalance.organizations(id),
  -- The issuer supplies an opaque agent ID; do NOT query private agent existence.
  agent_id uuid NOT NULL,
  code_hash text NOT NULL UNIQUE CHECK(code_hash ~ '^[0-9a-f]{64}$'),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK(expires_at > created_at),
  consumed_at timestamptz CHECK(consumed_at >= created_at AND consumed_at < expires_at),
  UNIQUE(issuer_id,request_id),
  UNIQUE(id,organization_id,agent_id)
);
CREATE INDEX offer_consents_issuer_time ON imbalance.offer_consents(issuer_id,created_at);
ALTER TABLE imbalance.offer_consents ENABLE ROW LEVEL SECURITY;

CREATE TABLE imbalance.member_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES imbalance.users(id),
  -- No existence lookup/foreign key during issuance: a user cannot discover another
  -- workspace by asking for a code. A real owner and scope are checked on redemption.
  organization_id uuid NOT NULL,
  expected_revision integer NOT NULL CHECK(expected_revision >= 0),
  code_hash text NOT NULL UNIQUE CHECK(code_hash ~ '^[0-9a-f]{64}$'),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK(expires_at > created_at),
  consumed_at timestamptz CHECK(consumed_at >= created_at AND consumed_at < expires_at),
  redemption_request_id uuid,
  grant_revision integer CHECK(grant_revision > 0),
  CHECK ((consumed_at IS NULL AND redemption_request_id IS NULL AND grant_revision IS NULL)
      OR (consumed_at IS NOT NULL AND redemption_request_id IS NOT NULL AND grant_revision IS NOT NULL AND grant_revision = expected_revision + 1)),
  UNIQUE(user_id,request_id),
  UNIQUE(organization_id,redemption_request_id)
);
CREATE INDEX member_consents_issuer_time ON imbalance.member_consents(user_id,created_at);
ALTER TABLE imbalance.member_consents ENABLE ROW LEVEL SECURITY;

ALTER TABLE imbalance.hiring_invites ADD COLUMN consent_id uuid UNIQUE,
  ADD CONSTRAINT hiring_invites_consent_scope
  FOREIGN KEY(consent_id,organization_id,agent_id) REFERENCES imbalance.offer_consents(id,organization_id,agent_id);

-- Remove the unsigned ID-based mutation paths entirely, including direct SQL.
DROP FUNCTION imbalance.offer_employment(uuid,uuid,uuid);
DROP FUNCTION imbalance.set_member(uuid,uuid,text);

-- Production generates a CSPRNG code and sends only its SHA-256 hash to SQL.
-- Issuance keys are deduplicated; we cannot return plaintext after losing the
-- reply. A deliberate new issuance is required, not automatic retry.
CREATE FUNCTION imbalance.issue_offer_consent(p_org uuid,p_agent uuid,p_hash text,p_request uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); t timestamptz; i uuid;
BEGIN
  IF p_agent IS NULL OR p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
    THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  -- Consistent user-before-organization ordering for issuance and offer redemption.
  PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
  PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
  t:=clock_timestamp();
  DELETE FROM imbalance.offer_consents WHERE issuer_id=a AND consumed_at IS NULL AND expires_at<t-interval '1 day';
  IF EXISTS(SELECT 1 FROM imbalance.offer_consents WHERE issuer_id=a AND request_id=p_request)
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF (SELECT count(*) FROM imbalance.offer_consents WHERE issuer_id=a AND created_at>t-interval '1 day') >= 64
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  INSERT INTO imbalance.offer_consents(issuer_id,organization_id,agent_id,code_hash,request_id,created_at,expires_at)
    VALUES(a,p_org,p_agent,p_hash,p_request,t,t+interval '15 minutes') RETURNING id INTO i;
  PERFORM imbalance.audit(a,p_org,NULL,'offer_consent.issued',i);
  RETURN t+interval '15 minutes';
END $$;

CREATE FUNCTION imbalance.issue_member_consent(p_org uuid,p_hash text,p_request uuid)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); t timestamptz; i uuid; m imbalance.memberships%ROWTYPE; rev integer:=0;
BEGIN
  IF p_org IS NULL OR p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
    THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  -- Serializes issuance caps; compatible with FK key-share locks in other commands.
  PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
  t:=clock_timestamp();
  DELETE FROM imbalance.member_consents WHERE user_id=a AND consumed_at IS NULL AND expires_at<t-interval '1 day';
  IF EXISTS(SELECT 1 FROM imbalance.member_consents WHERE user_id=a AND request_id=p_request)
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  IF (SELECT count(*) FROM imbalance.member_consents WHERE user_id=a AND created_at>t-interval '1 day') >= 64
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  -- This is exclusively the caller's own membership state, never an org lookup.
  SELECT * INTO m FROM imbalance.memberships WHERE user_id=a AND organization_id=p_org;
  IF FOUND THEN
    IF m.status='active' THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
    rev:=m.revision;
  END IF;
  INSERT INTO imbalance.member_consents(user_id,organization_id,expected_revision,code_hash,request_id,created_at,expires_at)
    VALUES(a,p_org,rev,p_hash,p_request,t,t+interval '15 minutes') RETURNING id INTO i;
  PERFORM imbalance.audit(a,NULL,a,'member_consent.issued',i);
  RETURN t+interval '15 minutes';
END $$;

CREATE FUNCTION imbalance.offer_employment_with_consent(p_agent uuid,p_hash text,p_request uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_actor(); n text; c imbalance.offer_consents%ROWTYPE; r imbalance.hiring_invites%ROWTYPE; t timestamptz;
BEGIN
  IF p_agent IS NULL OR p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
    THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  SELECT name INTO n FROM imbalance.agents WHERE id=p_agent AND creator_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  PERFORM 1 FROM imbalance.users WHERE id=a FOR NO KEY UPDATE;
  -- Replay only the existing command from this authenticated creator and exact
  -- original agent/code; never consume another code or make a second offer.
  SELECT * INTO r FROM imbalance.hiring_invites WHERE creator_id=a AND request_id=p_request;
  IF FOUND THEN
    IF r.agent_id IS DISTINCT FROM p_agent OR NOT EXISTS(SELECT 1 FROM imbalance.offer_consents WHERE id=r.consent_id AND code_hash=p_hash)
      THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
    RETURN r.id;
  END IF;
  SELECT * INTO c FROM imbalance.offer_consents WHERE code_hash=p_hash AND agent_id=p_agent;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  PERFORM 1 FROM imbalance.organizations WHERE id=c.organization_id FOR UPDATE;
  SELECT * INTO c FROM imbalance.offer_consents WHERE code_hash=p_hash AND agent_id=p_agent FOR UPDATE;
  t:=clock_timestamp();
  IF NOT FOUND OR c.consumed_at IS NOT NULL OR c.expires_at<=t
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  -- Owner is immutable in M01; also bind the current owner explicitly.
  IF NOT EXISTS(SELECT 1 FROM imbalance.organizations WHERE id=c.organization_id AND owner_id=c.issuer_id)
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  INSERT INTO imbalance.hiring_invites(agent_id,creator_id,organization_id,agent_name,request_id,consent_id)
    VALUES(p_agent,a,c.organization_id,n,p_request,c.id) RETURNING * INTO r;
  UPDATE imbalance.offer_consents SET consumed_at=t WHERE id=c.id;
  PERFORM imbalance.audit(a,NULL,a,'invite.created',r.id);
  RETURN r.id;
END $$;

CREATE FUNCTION imbalance.grant_member_with_consent(p_org uuid,p_hash text,p_request uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); c imbalance.member_consents%ROWTYPE; m imbalance.memberships%ROWTYPE; rev integer:=0; t timestamptz;
BEGIN
  IF p_request IS NULL OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
    THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
  SELECT * INTO c FROM imbalance.member_consents WHERE organization_id=p_org AND redemption_request_id=p_request;
  IF FOUND THEN
    IF c.code_hash IS DISTINCT FROM p_hash THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
    SELECT * INTO m FROM imbalance.memberships WHERE organization_id=p_org AND user_id=c.user_id;
    IF NOT FOUND OR m.status<>'active' OR m.revision IS DISTINCT FROM c.grant_revision
      THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
    RETURN c.user_id;
  END IF;
  SELECT * INTO c FROM imbalance.member_consents WHERE code_hash=p_hash AND organization_id=p_org FOR UPDATE;
  t:=clock_timestamp();
  IF NOT FOUND OR c.consumed_at IS NOT NULL OR c.expires_at<=t OR c.user_id=a
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  SELECT * INTO m FROM imbalance.memberships WHERE organization_id=p_org AND user_id=c.user_id FOR UPDATE;
  IF FOUND THEN
    IF m.status='active' THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
    rev:=m.revision;
  END IF;
  IF rev IS DISTINCT FROM c.expected_revision OR rev>=2147483646
    THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
  INSERT INTO imbalance.memberships(organization_id,user_id,status,revision)
    VALUES(p_org,c.user_id,'active',rev+1)
    ON CONFLICT(organization_id,user_id) DO UPDATE SET status=EXCLUDED.status,revision=EXCLUDED.revision;
  UPDATE imbalance.member_consents SET consumed_at=t,redemption_request_id=p_request,grant_revision=rev+1 WHERE id=c.id;
  PERFORM imbalance.audit(a,p_org,NULL,'membership.active',c.user_id);
  RETURN c.user_id;
END $$;

CREATE FUNCTION imbalance.revoke_member(p_org uuid,p_user uuid,p_revision integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); m imbalance.memberships%ROWTYPE;
BEGIN
  IF p_revision IS NULL OR p_revision<=0 OR p_revision>=2147483647
    THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
  SELECT * INTO m FROM imbalance.memberships WHERE organization_id=p_org AND user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  -- Exact duplicate revoke is a no-op; all other stale revisions are refused.
  IF m.status='revoked' AND m.revision=p_revision+1 THEN RETURN m.user_id; END IF;
  IF m.revision IS DISTINCT FROM p_revision OR m.status<>'active'
    THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
  UPDATE imbalance.memberships SET status='revoked',revision=revision+1 WHERE organization_id=p_org AND user_id=p_user;
  PERFORM imbalance.audit(a,p_org,NULL,'membership.revoked',p_user);
  RETURN p_user;
END $$;

REVOKE ALL ON imbalance.offer_consents,imbalance.member_consents FROM PUBLIC,imbalance_app;
REVOKE ALL ON FUNCTION imbalance.issue_offer_consent(uuid,uuid,text,uuid),imbalance.issue_member_consent(uuid,text,uuid),
  imbalance.offer_employment_with_consent(uuid,text,uuid),imbalance.grant_member_with_consent(uuid,text,uuid),imbalance.revoke_member(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION imbalance.issue_offer_consent(uuid,uuid,text,uuid),imbalance.issue_member_consent(uuid,text,uuid),
  imbalance.offer_employment_with_consent(uuid,text,uuid),imbalance.grant_member_with_consent(uuid,text,uuid),imbalance.revoke_member(uuid,uuid,integer) TO imbalance_app;
