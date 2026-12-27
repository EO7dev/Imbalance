-- Trusted offline operator imports signed held-out evidence. Runtime roles,
-- including the fixture evaluator, cannot import or modify this evidence.
CREATE TABLE imbalance.p04_evidence(
 evaluation_id uuid PRIMARY KEY, agent_id uuid NOT NULL, binding_digest text NOT NULL,
 suite text NOT NULL, evaluator text NOT NULL, evidence text NOT NULL UNIQUE,
 issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 signature text NOT NULL CHECK(signature~'^[A-Za-z0-9_-]{86}$'),
 payload text NOT NULL CHECK(octet_length(payload) BETWEEN 1 AND 16384),
 FOREIGN KEY(evaluation_id,agent_id,binding_digest) REFERENCES imbalance.m06_evaluations(id,agent_id,binding_digest),
 UNIQUE(evaluation_id,agent_id,binding_digest,suite,evaluator,evidence,issued_at,expires_at)
);
ALTER TABLE imbalance.p04_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.p04_evidence FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON imbalance.p04_evidence FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
ALTER TABLE imbalance.m06_certificates DROP CONSTRAINT m06_live_certification_disabled,
 ADD CONSTRAINT m06_live_certification_disabled FOREIGN KEY(evaluation_id,agent_id,binding_digest,private_suite_digest,evaluator_digest,live_evidence_digest,issued_at,expires_at)
 REFERENCES imbalance.p04_evidence(evaluation_id,agent_id,binding_digest,suite,evaluator,evidence,issued_at,expires_at),
 ADD UNIQUE(evaluation_id);
CREATE FUNCTION imbalance.p04_import(body text,sig text) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE b jsonb:=body::jsonb; ev imbalance.m06_evaluations; issued timestamptz; expiry timestamptz; cert uuid;
BEGIN
 SELECT * INTO STRICT ev FROM imbalance.m06_evaluations WHERE id=(b->>'evaluationId')::uuid FOR UPDATE;
 issued:=to_timestamp((b->>'issuedAt')::bigint/1000.0);
 expiry:=to_timestamp((b->>'expiresAt')::bigint/1000.0);
 IF b->>'kind' IS DISTINCT FROM 'imbalance.independent.v1' OR b->>'bindingDigest' IS DISTINCT FROM ev.binding_digest
 OR ev.baseline_binding_digest IS NOT NULL OR EXISTS(SELECT 1 FROM imbalance.m06_fixture_reports WHERE evaluation_id=ev.id)
 OR issued<ev.created_at OR issued>clock_timestamp() OR expiry<=clock_timestamp() OR expiry>issued+interval '30 days'
 OR imbalance.m05_digest(imbalance.m06_binding(ev.agent_id,ev.request_args->'candidate')) IS DISTINCT FROM ev.binding_digest
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.p04_evidence VALUES(ev.id,ev.agent_id,ev.binding_digest,b->>'suite',b->>'evaluator',b->>'evidence',issued,expiry,sig,body);
 INSERT INTO imbalance.m06_certificates(evaluation_id,agent_id,binding_digest,private_suite_digest,evaluator_digest,live_evidence_digest,issued_at,expires_at)
 VALUES(ev.id,ev.agent_id,ev.binding_digest,b->>'suite',b->>'evaluator',b->>'evidence',issued,expiry) RETURNING id INTO cert;
 RETURN cert;
END $$;
REVOKE ALL ON FUNCTION imbalance.p04_import(text,text) FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
