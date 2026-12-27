CREATE TABLE imbalance.p04_verifications(
 run_id uuid NOT NULL,ordinal integer NOT NULL,verification text PRIMARY KEY,
 evidence text NOT NULL,outcome text NOT NULL,binding text NOT NULL,
 payload text NOT NULL CHECK(octet_length(payload) BETWEEN 1 AND 16384),
 signature text NOT NULL CHECK(signature~'^[A-Za-z0-9_-]{86}$'),
 UNIQUE(run_id,ordinal,verification,evidence,outcome,binding)
);
ALTER TABLE imbalance.p04_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.p04_verifications FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON imbalance.p04_verifications FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
ALTER TABLE imbalance.m06_verified_outcomes DROP CONSTRAINT m06_live_career_credit_disabled,
 ADD CONSTRAINT m06_live_career_credit_disabled FOREIGN KEY(run_id,ordinal,verification_digest,evidence_digest,outcome,binding_digest)
 REFERENCES imbalance.p04_verifications(run_id,ordinal,verification,evidence,outcome,binding);
CREATE FUNCTION imbalance.p04_outcome(body text,sig text) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE b jsonb:=body::jsonb; rid uuid:=(b->>'runId')::uuid; n integer:=(b->>'ordinal')::integer; result uuid;
BEGIN
 INSERT INTO imbalance.p04_verifications VALUES(rid,n,b->>'verification',b->>'evidence',b->>'outcome',b->>'bindingDigest',body,sig);
 INSERT INTO imbalance.m06_verified_outcomes(agent_id,binding_digest,run_id,organization_id,employment_id,ordinal,evidence_digest,verification_digest,outcome)
 SELECT p.agent_id,r.binding_digest,x.id,x.organization_id,x.employment_id,n,d.digest,b->>'verification',b->>'outcome'
 FROM imbalance.m03_runs x JOIN imbalance.m03_execution_pins p ON p.id=x.pin_id
 JOIN imbalance.m03_deliverables d ON d.run_id=x.id AND d.ordinal=n
 JOIN imbalance.p02_receipts u ON u.run_id=x.id
 JOIN imbalance.m06_releases r ON r.agent_id=p.agent_id AND r.version_id=p.version_id AND r.artifact_id=p.artifact_id
 AND r.credential_revision=p.credential_revision AND r.snapshot_id IS NULL
 WHERE x.id=rid AND x.state='submitted' AND x.cleanup_confirmed AND x.usage IS NOT NULL
 AND d.digest=b->>'evidence' AND r.binding_digest=b->>'bindingDigest' AND u.digest=b->>'receipt'
 AND EXISTS(SELECT 1 FROM imbalance.m06_certificates c WHERE c.binding_digest=r.binding_digest AND c.agent_id=r.agent_id
 AND c.issued_at<=x.created_at AND c.expires_at>x.created_at AND NOT EXISTS(SELECT 1 FROM imbalance.m06_certificate_revocations WHERE certificate_id=c.id))
 RETURNING id INTO result;
 IF NOT FOUND THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION imbalance.p04_outcome(text,text) FROM PUBLIC,imbalance_worker,imbalance_app,imbalance_evaluator;
CREATE OR REPLACE FUNCTION imbalance.m06_profile(g uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('evaluations',coalesce((SELECT jsonb_agg(imbalance.m06_evaluation_json(x) ORDER BY x.created_at DESC,x.id) FROM imbalance.m06_evaluations x WHERE x.agent_id=g),'[]'::jsonb),
 'certifications',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'evaluationId',c.evaluation_id,'bindingDigest',c.binding_digest,
 'status',CASE WHEN v.certificate_id IS NOT NULL THEN 'revoked' WHEN c.expires_at<=statement_timestamp() THEN 'expired' ELSE 'valid' END,
 'issuedAt',imbalance.m05_time(c.issued_at),'expiresAt',imbalance.m05_time(c.expires_at)) ORDER BY c.issued_at DESC,c.id)
 FROM imbalance.m06_certificates c LEFT JOIN imbalance.m06_certificate_revocations v ON v.certificate_id=c.id WHERE c.agent_id=g),'[]'::jsonb),
 'career',jsonb_build_object('verifiedSuccesses',count(*) FILTER(WHERE outcome='verified_success'),'verifiedFailures',count(*) FILTER(WHERE outcome='verified_failure'),
 'securityIncidents',count(*) FILTER(WHERE outcome='security_incident'),'appropriateRefusals',count(*) FILTER(WHERE outcome='appropriate_refusal')),
 'liveVerificationAvailable',EXISTS(SELECT 1 FROM imbalance.m06_certificates WHERE agent_id=g))
 FROM imbalance.m06_verified_outcomes WHERE agent_id=g
$$;
CREATE FUNCTION imbalance.p05_schedule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE l imbalance.m08_listing_revisions;
BEGIN
 SELECT x.* INTO l FROM imbalance.employments e JOIN imbalance.p05_offers o ON e.invite_id=o.invite_id
 JOIN imbalance.m08_listing_revisions x ON x.agent_id=o.agent_id AND x.revision=o.revision WHERE e.id=NEW.employment_id;
 IF FOUND AND ((l.terms->>'intervalSeconds')::integer IS DISTINCT FROM NEW.interval_seconds OR
 EXISTS(SELECT 1 FROM imbalance.m03_schedules WHERE employment_id=NEW.employment_id AND active))
 THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION imbalance.p05_schedule_guard() FROM PUBLIC;
CREATE TRIGGER p05_schedule_guard BEFORE INSERT ON imbalance.m03_schedules FOR EACH ROW EXECUTE FUNCTION imbalance.p05_schedule_guard();
