-- A pre-revision-2 pending offer has no verified employer consent. Preserve its
-- row for inspection/revocation, but require a new consent-bound offer before
-- acceptance. Accepted legacy replay still returns only the original employment.
CREATE OR REPLACE FUNCTION imbalance.accept_invite(p_invite uuid,p_org uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(p_org); r imbalance.hiring_invites%ROWTYPE; e uuid;
BEGIN
 -- Lock order for all employment mutations: org first, then invite/employment.
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 SELECT * INTO r FROM imbalance.hiring_invites WHERE id=p_invite AND organization_id=p_org FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF r.status='accepted' THEN SELECT id INTO e FROM imbalance.employments WHERE invite_id=r.id; RETURN e; END IF;
 IF r.status<>'pending' OR r.consent_id IS NULL OR r.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'INVITE_UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.employments WHERE organization_id=p_org AND status IN ('active','suspended')) THEN RAISE EXCEPTION 'PILOT_LIMIT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.employments(agent_id,organization_id,invite_id,agent_name) VALUES(r.agent_id,p_org,r.id,r.agent_name) RETURNING id INTO e;
 INSERT INTO imbalance.deployments(employment_id,organization_id) VALUES(e,p_org);
 UPDATE imbalance.hiring_invites SET status='accepted' WHERE id=r.id;
 PERFORM imbalance.audit(a,p_org,NULL,'employment.created',e);
 RETURN e;
END $$;
