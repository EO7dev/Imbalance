-- M08 developing private hiring: immutable owner-only drafts, not advertised
-- listings or agreements. M06 live certification is still impossible.
SET LOCAL search_path=pg_catalog,imbalance;
CREATE FUNCTION imbalance.m08_text(v jsonb,n integer) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m02_text_valid(v,n) AND octet_length(v#>>'{}')<=n AND (v#>>'{}') COLLATE "C" ~ '^[ -~]+$',false)
$$;
CREATE FUNCTION imbalance.m08_terms_valid(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
DECLARE lim jsonb:=v->'limits'; p jsonb:=v->'price';
BEGIN
 RETURN coalesce(imbalance.m05_exact(v,ARRAY['title','responsibilities','limitations','capabilities','limits','intervalSeconds','computePayer','price'])
 AND imbalance.m08_text(v->'title',100) AND imbalance.m08_text(v->'responsibilities',1000) AND imbalance.m08_text(v->'limitations',1000)
 AND imbalance.m02_tool_ids_valid(v->'capabilities') AND imbalance.m05_exact(lim,ARRAY['maxTokens','maxToolCalls','maxSeconds','maxCostMicros'])
 AND imbalance.m05_int(lim->'maxTokens',1,100000) AND imbalance.m05_int(lim->'maxToolCalls',0,100)
 AND imbalance.m05_int(lim->'maxSeconds',1,3600) AND imbalance.m05_int(lim->'maxCostMicros',1,100000000)
 AND (v->'intervalSeconds'='null'::jsonb OR imbalance.m05_int(v->'intervalSeconds',60,604800))
 AND v->>'computePayer'='creator' AND imbalance.m05_exact(p,ARRAY['currency','monthlyMinor','settlement'])
 AND p->>'currency'='USD' AND p->>'settlement'='manual' AND imbalance.m05_int(p->'monthlyMinor',0,10000000),false);
END $$;
CREATE TABLE imbalance.m08_listing_revisions(
 agent_id uuid NOT NULL,creator_id uuid NOT NULL,revision integer NOT NULL CHECK(revision BETWEEN 1 AND 64),
 request_id uuid NOT NULL,command_digest text NOT NULL CHECK(command_digest~'^[0-9a-f]{64}$'),
 evaluation_id uuid NOT NULL,binding_digest text NOT NULL,terms jsonb NOT NULL CHECK(imbalance.m08_terms_valid(terms) AND octet_length(terms::text)<=8192),
 status text NOT NULL CHECK(status IN('draft','withdrawn')),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(agent_id,revision),UNIQUE(creator_id,request_id),
 FOREIGN KEY(agent_id,creator_id) REFERENCES imbalance.agents(id,creator_id),
 FOREIGN KEY(evaluation_id,agent_id,binding_digest) REFERENCES imbalance.m06_evaluations(id,agent_id,binding_digest)
);
ALTER TABLE imbalance.m08_listing_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.m08_listing_revisions FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
CREATE TRIGGER m08_listing_immutable BEFORE UPDATE OR DELETE ON imbalance.m08_listing_revisions FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();
CREATE FUNCTION imbalance.m08_listing_json(x imbalance.m08_listing_revisions) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('agentId',x.agent_id,'revision',x.revision,'evaluationId',x.evaluation_id,
 'candidate',imbalance.m06_candidate_json(r),'bindingDigest',x.binding_digest,'terms',x.terms,'status',x.status,
 'certification','unverified','hiringAvailable',false,'createdAt',imbalance.m05_time(x.created_at))
 FROM imbalance.m06_releases r WHERE r.agent_id=x.agent_id AND r.binding_digest=x.binding_digest
$$;
CREATE FUNCTION imbalance.m08_listings(g uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM imbalance.m05_creator(g);
 RETURN jsonb_build_object('items',coalesce((SELECT jsonb_agg(imbalance.m08_listing_json(x) ORDER BY x.revision DESC) FROM imbalance.m08_listing_revisions x WHERE x.agent_id=g),'[]'::jsonb));
END $$;
CREATE FUNCTION imbalance.m08_listing_command(g uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m05_creator(g); x imbalance.m08_listing_revisions%ROWTYPE; prior imbalance.m08_listing_revisions%ROWTYPE; ev imbalance.m06_evaluations%ROWTYPE; verified_binding jsonb; ver imbalance.agent_versions%ROWTYPE; lim text; rev integer; terms_arg jsonb; digest_arg text;
BEGIN
 IF k IS NULL OR NOT coalesce(imbalance.m05_int(b->'expectedRevision',0,64) AND
 ((b->>'kind'='draft' AND imbalance.m05_exact(b,ARRAY['kind','expectedRevision','evaluationId','terms']) AND imbalance.m06_uuid(b->'evaluationId') AND imbalance.m08_terms_valid(b->'terms')) OR
 (b->>'kind'='withdraw' AND imbalance.m05_exact(b,ARRAY['kind','expectedRevision']) AND imbalance.m05_int(b->'expectedRevision',1,64))),false)
 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 digest_arg:=imbalance.m05_digest(b);
 PERFORM pg_advisory_xact_lock(808015,hashtext(a::text));
 PERFORM imbalance.m05_creator(g);
 SELECT * INTO x FROM imbalance.m08_listing_revisions WHERE creator_id=a AND request_id=k;
 IF FOUND THEN
  IF x.agent_id IS DISTINCT FROM g OR x.command_digest IS DISTINCT FROM digest_arg THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN imbalance.m08_listing_json(x);
 END IF;
 SELECT * INTO prior FROM imbalance.m08_listing_revisions WHERE agent_id=g ORDER BY revision DESC LIMIT 1;
 rev:=coalesce(prior.revision,0);
 IF rev IS DISTINCT FROM (b->>'expectedRevision')::integer THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF rev>=64 OR (b->>'kind'='draft' AND (rev>=63 OR (SELECT count(*) FROM imbalance.m08_listing_revisions WHERE creator_id=a)>=2048)) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF b->>'kind'='withdraw' THEN
  IF prior.status IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
  SELECT * INTO ev FROM imbalance.m06_evaluations WHERE id=prior.evaluation_id AND agent_id=g;
  terms_arg:=prior.terms;
 ELSE
  SELECT * INTO ev FROM imbalance.m06_evaluations WHERE id=(b->>'evaluationId')::uuid AND agent_id=g AND creator_id=a;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  verified_binding:=imbalance.m06_binding(g,ev.request_args->'candidate');
  IF imbalance.m05_digest(verified_binding) IS DISTINCT FROM ev.binding_digest THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
  terms_arg:=b->'terms';
  IF NOT ((verified_binding->'capabilities') @> (terms_arg->'capabilities')) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  SELECT * INTO ver FROM imbalance.agent_versions WHERE id=(verified_binding->>'versionId')::uuid AND agent_id=g;
  FOREACH lim IN ARRAY ARRAY['maxTokens','maxToolCalls','maxSeconds','maxCostMicros'] LOOP
   IF (terms_arg->'limits'->>lim)::numeric>(ver.config->'limits'->>lim)::numeric THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  END LOOP;
 END IF;
 INSERT INTO imbalance.m08_listing_revisions(agent_id,creator_id,revision,request_id,command_digest,evaluation_id,binding_digest,terms,status)
 VALUES(g,a,rev+1,k,digest_arg,ev.id,ev.binding_digest,terms_arg,CASE WHEN b->>'kind'='withdraw' THEN 'withdrawn' ELSE 'draft' END) RETURNING * INTO x;
 PERFORM imbalance.audit(a,NULL,a,'m08.listing.'||x.status,g);
 RETURN imbalance.m08_listing_json(x);
END $$;
-- No invite nor consent is consumed until a real certificate/activation gate
-- exists. In particular, do not use M01's development invite as a substitute.
CREATE FUNCTION imbalance.m08_hire_preflight(g uuid,b jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE x imbalance.m08_listing_revisions%ROWTYPE;
BEGIN
 PERFORM imbalance.m05_creator(g);
 IF NOT coalesce(imbalance.m05_exact(b,ARRAY['expectedRevision','bindingDigest','certificateId']) AND imbalance.m05_int(b->'expectedRevision',1,64) AND imbalance.m06_hash(b->'bindingDigest') AND imbalance.m06_uuid(b->'certificateId'),false) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO x FROM imbalance.m08_listing_revisions WHERE agent_id=g ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF x.revision IS DISTINCT FROM (b->>'expectedRevision')::integer OR x.binding_digest IS DISTINCT FROM b->>'bindingDigest' THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF x.status<>'draft' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001';
END $$;
CREATE FUNCTION imbalance.m08_export(o uuid,e uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE emp imbalance.employments%ROWTYPE; data jsonb; n integer; settled bigint; outstanding bigint; uncertain bigint; cleanup bigint;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);
 SELECT * INTO emp FROM imbalance.employments WHERE organization_id=o AND id=e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT coalesce(jsonb_agg(imbalance.m03_task_json(t) ORDER BY t.created_at DESC,t.id DESC),'[]'::jsonb),count(*) INTO data,n
 FROM (SELECT * FROM imbalance.m03_tasks WHERE organization_id=o AND employment_id=e ORDER BY created_at DESC,id DESC LIMIT 101) t;
 IF n=101 THEN data:=data-100; END IF;
 SELECT coalesce(sum((usage->>'maxCostMicros')::bigint),0),coalesce(sum((reserved->>'maxCostMicros')::bigint) FILTER(WHERE usage IS NULL),0),
 count(*) FILTER(WHERE state='reconciliation_required'),count(*) FILTER(WHERE NOT cleanup_confirmed)
 INTO settled,outstanding,uncertain,cleanup FROM imbalance.m03_runs WHERE organization_id=o AND employment_id=e;
 RETURN jsonb_build_object('organizationId',o,'employmentId',e,'status',emp.status,'revision',emp.revision,'scope','employment_metadata_only',
 'tasks',data,'truncated',n=101,'costs',jsonb_build_object('settledMicros',settled,'outstandingReservedMicros',outstanding,'uncertainRuns',uncertain,'unconfirmedCleanup',cleanup),'createdAt',imbalance.m05_time(clock_timestamp()));
END $$;
DO $$DECLARE r record; BEGIN
 FOR r IN SELECT p.oid::regprocedure fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND p.proname LIKE 'm08_%' LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator',r.fn);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION imbalance.m08_listings(uuid),imbalance.m08_listing_command(uuid,uuid,jsonb),imbalance.m08_hire_preflight(uuid,jsonb),imbalance.m08_export(uuid,uuid) TO imbalance_app;
