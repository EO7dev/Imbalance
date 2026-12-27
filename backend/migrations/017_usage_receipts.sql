CREATE TABLE imbalance.p02_receipts(
 run_id uuid PRIMARY KEY REFERENCES imbalance.m03_runs(id),digest text NOT NULL UNIQUE CHECK(digest~'^[0-9a-f]{64}$'),
 received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE imbalance.p02_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.p02_receipts FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
CREATE FUNCTION imbalance.p02_finish(rid uuid,f uuid,o text,u jsonb,p jsonb,h text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs;
BEGIN
 r:=imbalance.m03_locked_run(rid,f,false);
 IF r.sandbox_id IS NULL OR p->'cleanupConfirmed' IS DISTINCT FROM 'true'::jsonb OR u IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.p02_receipts(run_id,digest) VALUES(rid,h);
 RETURN imbalance.m03_finish(rid,f,o,u,p);
END $$;
REVOKE ALL ON FUNCTION imbalance.p02_finish(uuid,uuid,text,jsonb,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION imbalance.p02_finish(uuid,uuid,text,jsonb,jsonb,text) TO imbalance_worker;
