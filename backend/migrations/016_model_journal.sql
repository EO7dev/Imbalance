-- Only the fenced worker can retrieve the current encrypted envelope.
CREATE TABLE imbalance.p01_calls(
 run_id uuid REFERENCES imbalance.m03_runs(id) NOT NULL, ordinal integer CHECK(ordinal BETWEEN 1 AND 512),
 digest text NOT NULL CHECK(digest~'^[0-9a-f]{64}$'), reserved_tokens integer NOT NULL CHECK(reserved_tokens>0),
 tokens integer CHECK(tokens BETWEEN 1 AND reserved_tokens), generation text UNIQUE CHECK(generation~'^gen-[a-zA-Z0-9_-]{1,240}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), settled_at timestamptz,
 PRIMARY KEY(run_id,ordinal), CHECK((tokens IS NULL)=(generation IS NULL) AND (tokens IS NULL)=(settled_at IS NULL))
);
ALTER TABLE imbalance.p01_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.p01_calls FROM PUBLIC,imbalance_worker,imbalance_app,imbalance_evaluator;

CREATE FUNCTION imbalance.p01_route(rid uuid,f uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs; result jsonb;
BEGIN
 r:=imbalance.m03_locked_run(rid,f,true);
 SELECT jsonb_build_object('model',c.model,'endpoint',c.endpoint,'binding',jsonb_build_object('ownerId',c.creator_id,'credentialId',c.id,'revision',c.revision),
 'encrypted',jsonb_build_object('keyId',s.key_id,'nonce',s.nonce,'tag',s.tag,'ciphertext',s.ciphertext))
 INTO result FROM imbalance.m03_execution_pins p JOIN imbalance.provider_connections c ON c.id=p.credential_id AND c.revision=p.credential_revision
 JOIN imbalance.provider_secrets s ON s.credential_id=c.id AND s.creator_id=c.creator_id AND s.revision=c.revision
 WHERE p.id=r.pin_id AND c.state='ready' AND r.sandbox_id IS NOT NULL;
 IF result IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 RETURN result;
END $$;

CREATE FUNCTION imbalance.p01_reserve(rid uuid,f uuid,i integer,h text,n integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs;
BEGIN
 r:=imbalance.m03_locked_run(rid,f,true);
 IF r.sandbox_id IS NULL OR EXISTS(SELECT 1 FROM imbalance.p01_calls WHERE run_id=rid AND (ordinal>=i OR tokens IS NULL)) THEN
 RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 IF n+(SELECT coalesce(sum(tokens),0) FROM imbalance.p01_calls WHERE run_id=rid)>(r.reserved->>'maxTokens')::bigint THEN
 RAISE EXCEPTION 'BUDGET_EXHAUSTED' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.p01_calls(run_id,ordinal,digest,reserved_tokens) VALUES(rid,i,h,n);
 RETURN true;
END $$;
CREATE FUNCTION imbalance.p01_settle(rid uuid,f uuid,i integer,h text,n integer,ref text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM imbalance.m03_locked_run(rid,f,false);
 UPDATE imbalance.p01_calls SET tokens=n,generation=ref,settled_at=clock_timestamp()
 WHERE run_id=rid AND ordinal=i AND digest=h AND tokens IS NULL;
 RETURN FOUND;
END $$;
CREATE FUNCTION imbalance.p01_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF OLD.state='running' AND NEW.state<>'running' AND
 (EXISTS(SELECT 1 FROM imbalance.p01_calls WHERE run_id=OLD.id AND tokens IS NULL)
 OR (SELECT sum(tokens) FROM imbalance.p01_calls WHERE run_id=OLD.id)>(NEW.usage->>'maxTokens')::bigint)
 THEN NEW.state:='reconciliation_required';NEW.usage:=NULL; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER p01_guard BEFORE UPDATE ON imbalance.m03_runs FOR EACH ROW EXECUTE FUNCTION imbalance.p01_guard();
REVOKE ALL ON FUNCTION imbalance.p01_guard(),imbalance.p01_route(uuid,uuid),imbalance.p01_reserve(uuid,uuid,integer,text,integer),imbalance.p01_settle(uuid,uuid,integer,text,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION imbalance.p01_route(uuid,uuid),imbalance.p01_reserve(uuid,uuid,integer,text,integer),imbalance.p01_settle(uuid,uuid,integer,text,integer,text) TO imbalance_worker;
