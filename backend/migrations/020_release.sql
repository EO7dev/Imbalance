-- A production database stays in production mode after expiry or revocation.
CREATE TABLE imbalance.p06_release(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 digest text NOT NULL CHECK(digest~'^[0-9a-f]{64}$'), expires_at timestamptz NOT NULL,
 revoked boolean NOT NULL DEFAULT false
);
ALTER TABLE imbalance.p06_release ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.p06_release FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
CREATE FUNCTION imbalance.p06_current(expected text) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
 SELECT CASE WHEN expected IS NULL THEN NOT EXISTS(SELECT 1 FROM imbalance.p06_release)
 ELSE EXISTS(SELECT 1 FROM imbalance.p06_release WHERE digest=expected AND NOT revoked AND expires_at>clock_timestamp()) END
$$;
REVOKE ALL ON FUNCTION imbalance.p06_current(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION imbalance.p06_current(text) TO imbalance_worker,imbalance_app;

-- No development employment or unbound jobs may cross the production boundary.
CREATE FUNCTION imbalance.p06_employment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM imbalance.p06_release) AND NOT EXISTS(
  SELECT 1 FROM imbalance.p05_offers a CROSS JOIN imbalance.p06_release r
  WHERE a.invite_id=NEW.invite_id AND a.agent_id=NEW.agent_id AND NOT r.revoked AND r.expires_at>clock_timestamp())
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION imbalance.p06_employment() FROM PUBLIC;
CREATE TRIGGER p06_employment BEFORE INSERT ON imbalance.employments FOR EACH ROW EXECUTE FUNCTION imbalance.p06_employment();

ALTER FUNCTION imbalance.m03_pin_current(uuid) RENAME TO p06_certified_pin;
CREATE FUNCTION imbalance.m03_pin_current(p_pin uuid) RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,imbalance AS $$
 SELECT imbalance.p06_certified_pin(p_pin) AND (NOT EXISTS(SELECT 1 FROM imbalance.p06_release) OR EXISTS(
 SELECT 1 FROM imbalance.p06_release r CROSS JOIN imbalance.m03_execution_pins p
 JOIN imbalance.employments e ON e.id=p.employment_id JOIN imbalance.p05_offers a ON a.invite_id=e.invite_id
 WHERE p.id=p_pin AND NOT r.revoked AND r.expires_at>clock_timestamp()))
$$;
REVOKE ALL ON FUNCTION imbalance.m03_pin_current(uuid) FROM PUBLIC;
CREATE FUNCTION imbalance.p06_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF OLD.state='running' AND NEW.state<>'running' AND OLD.provision_started
 AND EXISTS(SELECT 1 FROM imbalance.p06_release)
 AND NOT EXISTS(SELECT 1 FROM imbalance.p02_receipts WHERE run_id=OLD.id)
 THEN NEW.state:='reconciliation_required';NEW.usage:=NULL; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION imbalance.p06_receipt() FROM PUBLIC;
CREATE TRIGGER p06_receipt BEFORE UPDATE ON imbalance.m03_runs FOR EACH ROW EXECUTE FUNCTION imbalance.p06_receipt();
