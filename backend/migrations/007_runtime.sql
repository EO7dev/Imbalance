-- M03 durable control plane. No execution of agent code or external calls in SQL.
SET LOCAL search_path=pg_catalog,imbalance;
CREATE FUNCTION imbalance.m03_units_add(a jsonb,b jsonb,sign integer DEFAULT 1) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_object_agg(k, (a->>k)::bigint+sign*(b->>k)::bigint) FROM jsonb_object_keys(a) k
$$;
CREATE FUNCTION imbalance.m03_units_le(a jsonb,b jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(bool_and((a->>k)::bigint<=(b->>k)::bigint),false) FROM jsonb_object_keys(a) k
$$;
CREATE FUNCTION imbalance.m03_zero_units() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT '{"maxCostMicros":0,"maxTokens":0,"maxToolCalls":0,"maxSeconds":0,"maxComputeSeconds":0,"maxStorageBytes":0}'::jsonb
$$;
CREATE TABLE imbalance.m03_tasks(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, employment_id uuid NOT NULL,pin_id uuid NOT NULL,event_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN('assignment','message','scheduled')),payload jsonb NOT NULL CHECK(octet_length(payload::text)<=20000),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN('queued','running','submitted','failed','cancelled','reconciliation_required')),
 schedule_id uuid, occurrence_at timestamptz,
 CHECK((kind='scheduled')=(schedule_id IS NOT NULL AND occurrence_at IS NOT NULL)),
 cancel_requested boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 available_at timestamptz NOT NULL DEFAULT clock_timestamp(), attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 UNIQUE(employment_id,event_id), UNIQUE(id,organization_id,employment_id,pin_id),
 FOREIGN KEY(pin_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id));
CREATE INDEX m03_tasks_queue ON imbalance.m03_tasks(available_at,id) WHERE state='queued';
CREATE TABLE imbalance.m03_schedules(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),organization_id uuid NOT NULL,employment_id uuid NOT NULL,pin_id uuid NOT NULL,event_id uuid NOT NULL,
 first_at timestamptz NOT NULL,next_at timestamptz NOT NULL, interval_seconds integer NOT NULL CHECK(interval_seconds BETWEEN 60 AND 604800),
 payload jsonb NOT NULL CHECK(octet_length(payload::text)<=20000),active boolean NOT NULL DEFAULT true, UNIQUE(employment_id,event_id),
 FOREIGN KEY(pin_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id));
CREATE INDEX m03_schedules_due ON imbalance.m03_schedules(next_at,id) WHERE active;
CREATE TABLE imbalance.m03_runs(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),task_id uuid NOT NULL,organization_id uuid NOT NULL,employment_id uuid NOT NULL,pin_id uuid NOT NULL,
 fence uuid NOT NULL DEFAULT gen_random_uuid(),lease_until timestamptz NOT NULL,deadline_at timestamptz NOT NULL,artifact_digest text NOT NULL CHECK(artifact_digest~'^[0-9a-f]{64}$'),
 state text NOT NULL DEFAULT 'running' CHECK(state IN('running','submitted','failed','cancelled','reconciliation_required')),
 reserved jsonb NOT NULL CHECK(imbalance.m03_budget_valid(reserved)),usage jsonb CHECK(usage IS NULL OR imbalance.m03_budget_valid(usage)),storage_used bigint NOT NULL DEFAULT 0 CHECK(storage_used BETWEEN 0 AND 104857600),
 provision_started boolean NOT NULL DEFAULT false,sandbox_id text CHECK(length(sandbox_id) BETWEEN 1 AND 128),cleanup_confirmed boolean NOT NULL DEFAULT false,
 receipt jsonb CHECK(octet_length(receipt::text)<=4096), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(task_id,organization_id,employment_id,pin_id) REFERENCES imbalance.m03_tasks(id,organization_id,employment_id,pin_id));
-- One external execution at a time, including uncertain cleanup, for an employment.
CREATE UNIQUE INDEX m03_one_run ON imbalance.m03_runs(employment_id) WHERE state IN('running','reconciliation_required');
CREATE TABLE imbalance.m03_checkpoints(
 employment_id uuid NOT NULL, organization_id uuid NOT NULL,pin_id uuid NOT NULL, format text NOT NULL CHECK(length(format) BETWEEN 1 AND 80),
 version integer NOT NULL CHECK(version>0), state jsonb NOT NULL CHECK(octet_length(state::text)<=65536),
 PRIMARY KEY(employment_id,pin_id), FOREIGN KEY(pin_id,organization_id,employment_id) REFERENCES imbalance.m03_execution_pins(id,organization_id,employment_id));
CREATE TABLE imbalance.m03_progress(run_id uuid NOT NULL REFERENCES imbalance.m03_runs(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 10000),message text NOT NULL CHECK(octet_length(message) BETWEEN 1 AND 4096),PRIMARY KEY(run_id,ordinal));
CREATE TABLE imbalance.m03_deliverables(run_id uuid NOT NULL REFERENCES imbalance.m03_runs(id),ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 10000),name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),content text NOT NULL CHECK(octet_length(content)<=65536),digest text NOT NULL CHECK(digest~'^[0-9a-f]{64}$'),state text NOT NULL DEFAULT 'submitted' CHECK(state='submitted'),PRIMARY KEY(run_id,ordinal));
ALTER TABLE imbalance.m03_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.m03_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.m03_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.m03_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.m03_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE imbalance.m03_deliverables ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION imbalance.m03_task_json(t imbalance.m03_tasks) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',t.id,'pinId',t.pin_id,'eventId',t.event_id,'kind',t.kind,'state',t.state,'createdAt',t.created_at,'updatedAt',t.updated_at,'cancelRequested',t.cancel_requested)
$$;
CREATE FUNCTION imbalance.m03_schedule_json(s imbalance.m03_schedules) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',s.id,'pinId',s.pin_id,'eventId',s.event_id,'nextAt',s.next_at,'intervalSeconds',s.interval_seconds,'active',s.active)
$$;
CREATE FUNCTION imbalance.m03_json_bounded(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 WITH RECURSIVE nodes(js,depth) AS (
 SELECT v,0
 UNION ALL
 SELECT child,depth+1 FROM nodes
 CROSS JOIN LATERAL (
 SELECT value child FROM jsonb_each(CASE WHEN jsonb_typeof(js)='object' THEN js ELSE '{}'::jsonb END)
 UNION ALL
 SELECT value child FROM jsonb_array_elements(CASE WHEN jsonb_typeof(js)='array' THEN js ELSE '[]'::jsonb END)
 ) x WHERE depth<13
 )
 SELECT coalesce(v IS NOT NULL AND octet_length(v::text)<=65536 AND count(*)<=2048 AND bool_and(depth<=12
 AND CASE jsonb_typeof(js) WHEN 'object' THEN
 (SELECT count(*)<=256 AND coalesce(bool_and(length(key)>0 AND octet_length(key)<=128 AND key !~ '[[:cntrl:]]' AND key NOT IN('__proto__','prototype','constructor')),true) FROM jsonb_object_keys(js) AS key)
 WHEN 'array' THEN jsonb_array_length(js)<=512
 WHEN 'number' THEN abs((js#>>'{}')::numeric)<=9007199254740991
 ELSE true END),false) FROM nodes
$$;
CREATE FUNCTION imbalance.m03_insert_task(o uuid,e uuid,p uuid,k uuid,kind_arg text,body jsonb,schedule_id_arg uuid DEFAULT NULL, occurrence_arg timestamptz DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE prior imbalance.m03_tasks%ROWTYPE; result uuid;
BEGIN
 IF o IS NULL OR e IS NULL OR p IS NULL OR k IS NULL OR kind_arg NOT IN('assignment','message','scheduled') OR NOT imbalance.m03_json_bounded(body) OR octet_length(body::text)>20000 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF kind_arg='assignment' THEN
  IF jsonb_typeof(body)<>'object' OR NOT(body ?& ARRAY['objective','acceptanceCriteria','payload']) OR body-ARRAY['objective','acceptanceCriteria','payload']<>'{}'::jsonb
    OR jsonb_typeof(body->'objective')<>'string' OR octet_length(body->>'objective') NOT BETWEEN 1 AND 4096
    OR jsonb_typeof(body->'acceptanceCriteria')<>'array' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  IF jsonb_array_length(body->'acceptanceCriteria') NOT BETWEEN 1 AND 16 OR EXISTS(SELECT 1 FROM jsonb_array_elements(body->'acceptanceCriteria') x WHERE jsonb_typeof(x)<>'string' OR octet_length(x#>>'{}') NOT BETWEEN 1 AND 1024) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 ELSIF kind_arg='message' THEN
  IF jsonb_typeof(body)<>'object' OR NOT(body ? 'message') OR body-'message'<>'{}'::jsonb OR jsonb_typeof(body->'message')<>'string' OR octet_length(body->>'message') NOT BETWEEN 1 AND 8192 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 END IF;
 -- serialize task quotas across pins, and identical idempotency keys
 PERFORM 1 FROM imbalance.employments WHERE id=e AND organization_id=o FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO prior FROM imbalance.m03_tasks WHERE employment_id=e AND event_id=k;
 IF FOUND THEN
 IF prior.pin_id<>p OR prior.kind<>kind_arg OR prior.payload IS DISTINCT FROM body THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 RETURN prior.id; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.m03_execution_pins WHERE id=p AND organization_id=o AND employment_id=e) OR NOT coalesce(imbalance.m03_pin_current(p),false) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m03_tasks WHERE employment_id=e)>=1024 OR (SELECT count(*) FROM imbalance.m03_tasks WHERE employment_id=e AND state IN('queued','running','reconciliation_required'))>=32 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m03_tasks(organization_id,employment_id,pin_id,event_id,kind,payload,schedule_id,occurrence_at) VALUES(o,e,p,k,kind_arg,body,schedule_id_arg,occurrence_arg) RETURNING id INTO result;
 IF kind_arg<>'scheduled' THEN PERFORM imbalance.audit(imbalance.require_actor(),o,NULL,'m03_task.enqueued',result); END IF;
 RETURN result;
END $$;
CREATE FUNCTION imbalance.m03_enqueue(o uuid,e uuid,p uuid,k uuid,kind_arg text,body jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o); r uuid;
BEGIN
 IF kind_arg NOT IN('assignment','message') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 r:=imbalance.m03_insert_task(o,e,p,k,kind_arg,body);
 RETURN r;
END $$;
CREATE FUNCTION imbalance.m03_list_tasks(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.require_owner(o); RETURN QUERY SELECT imbalance.m03_task_json(t) FROM imbalance.m03_tasks t WHERE organization_id=o AND employment_id=e ORDER BY created_at DESC,id LIMIT 100; END $$;
CREATE FUNCTION imbalance.m03_task_detail(o uuid,e uuid,t_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE t imbalance.m03_tasks%ROWTYPE;
BEGIN PERFORM imbalance.require_owner(o); SELECT * INTO t FROM imbalance.m03_tasks WHERE id=t_id AND organization_id=o AND employment_id=e;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN imbalance.m03_task_json(t)||jsonb_build_object('payload',t.payload,'runs',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'state',r.state,'reserved',r.reserved,'usage',r.usage,'artifactDigest',r.artifact_digest,'cleanupConfirmed',r.cleanup_confirmed) ORDER BY r.created_at) FROM imbalance.m03_runs r WHERE task_id=t.id),'[]'::jsonb),
 'progress',coalesce((SELECT jsonb_agg(jsonb_build_object('runId',p.run_id,'ordinal',p.ordinal,'message',p.message) ORDER BY p.run_id,p.ordinal) FROM imbalance.m03_progress p JOIN imbalance.m03_runs r ON r.id=p.run_id WHERE r.task_id=t.id),'[]'::jsonb),
 'deliverables',coalesce((SELECT jsonb_agg(jsonb_build_object('runId',d.run_id,'ordinal',d.ordinal,'name',d.name,'content',d.content,'digest',d.digest,'state',d.state) ORDER BY d.run_id,d.ordinal) FROM imbalance.m03_deliverables d JOIN imbalance.m03_runs r ON r.id=d.run_id WHERE r.task_id=t.id),'[]'::jsonb));
END $$;
CREATE FUNCTION imbalance.m03_cancel(o uuid,e uuid,t_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o);
BEGIN UPDATE imbalance.m03_tasks SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,updated_at=clock_timestamp() WHERE id=t_id AND organization_id=o AND employment_id=e AND state IN('queued','running') AND NOT cancel_requested; IF FOUND THEN PERFORM imbalance.audit(a,o,NULL,'m03_task.cancel_requested',t_id); RETURN true; END IF; RETURN false; END $$;
CREATE FUNCTION imbalance.m03_schedule(o uuid,e uuid,p uuid,k uuid,first_time timestamptz,interval_s integer,body jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE prior imbalance.m03_schedules%ROWTYPE; result uuid;
BEGIN PERFORM imbalance.require_owner(o);
 IF p IS NULL OR k IS NULL OR first_time IS NULL OR NOT isfinite(first_time) OR interval_s NOT BETWEEN 60 AND 604800 OR NOT imbalance.m03_json_bounded(body) OR octet_length(body::text)>20000 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 PERFORM 1 FROM imbalance.employments WHERE id=e AND organization_id=o FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO prior FROM imbalance.m03_schedules WHERE employment_id=e AND event_id=k;
 IF FOUND THEN IF prior.pin_id<>p OR prior.first_at<>first_time OR prior.interval_seconds<>interval_s OR prior.payload IS DISTINCT FROM body THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; RETURN prior.id; END IF;
 IF first_time<clock_timestamp()-interval '1 minute' OR first_time>clock_timestamp()+interval '30 days' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.m03_execution_pins WHERE id=p AND organization_id=o AND employment_id=e) OR NOT coalesce(imbalance.m03_pin_current(p),false) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF (SELECT count(*) FROM imbalance.m03_schedules WHERE employment_id=e)>=128 OR (SELECT count(*) FROM imbalance.m03_schedules WHERE employment_id=e AND active)>=8 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m03_schedules(organization_id,employment_id,pin_id,event_id,first_at,next_at,interval_seconds,payload) VALUES(o,e,p,k,first_time,first_time,interval_s,body) RETURNING id INTO result; PERFORM imbalance.audit(imbalance.require_actor(),o,NULL,'m03_schedule.created',result); RETURN result;
END $$;
CREATE FUNCTION imbalance.m03_list_schedules(o uuid,e uuid) RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.require_owner(o); RETURN QUERY SELECT imbalance.m03_schedule_json(s) FROM imbalance.m03_schedules s WHERE organization_id=o AND employment_id=e ORDER BY id LIMIT 128; END $$;
CREATE FUNCTION imbalance.m03_cancel_schedule(o uuid,e uuid,s_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.require_owner(o);
BEGIN UPDATE imbalance.m03_schedules SET active=false WHERE id=s_id AND organization_id=o AND employment_id=e AND active; IF FOUND THEN PERFORM imbalance.audit(a,o,NULL,'m03_schedule.cancelled',s_id); RETURN true; END IF; RETURN false; END $$;
CREATE FUNCTION imbalance.m03_tick() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE s imbalance.m03_schedules%ROWTYPE; n integer:=0; k uuid; at_time timestamptz:=clock_timestamp();
BEGIN
 FOR s IN SELECT * FROM imbalance.m03_schedules WHERE active AND next_at<=at_time ORDER BY next_at,id LIMIT 32 FOR UPDATE SKIP LOCKED LOOP
 IF NOT coalesce(imbalance.m03_pin_current(s.pin_id),false) THEN UPDATE imbalance.m03_schedules SET active=false WHERE id=s.id; CONTINUE; END IF;
 k:=md5(s.id::text||':'||extract(epoch FROM s.next_at)::text)::uuid;
 BEGIN PERFORM imbalance.m03_insert_task(s.organization_id,s.employment_id,s.pin_id,k,'scheduled',s.payload,s.id,s.next_at); n:=n+1;
 EXCEPTION WHEN raise_exception THEN IF SQLERRM='UNAVAILABLE' THEN UPDATE imbalance.m03_schedules SET active=false WHERE id=s.id; CONTINUE; ELSE RAISE; END IF; END;
 UPDATE imbalance.m03_schedules SET next_at=at_time+make_interval(secs=>s.interval_seconds) WHERE id=s.id;
 END LOOP; RETURN n;
END $$;
CREATE FUNCTION imbalance.m03_claim() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE t imbalance.m03_tasks%ROWTYPE; p imbalance.m03_execution_pins%ROWTYPE; r imbalance.m03_runs%ROWTYPE; u jsonb; remaining jsonb; limits jsonb; reserved_now jsonb; dur integer;
BEGIN
 IF NOT pg_try_advisory_xact_lock(303007::bigint) THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM imbalance.m03_runs WHERE state IN('running','reconciliation_required'))>=8 THEN RETURN NULL; END IF;
 FOR t IN SELECT * FROM imbalance.m03_tasks WHERE state='queued' AND available_at<=clock_timestamp() ORDER BY available_at,id LIMIT 32 FOR UPDATE SKIP LOCKED LOOP
 IF NOT coalesce(imbalance.m03_pin_current(t.pin_id),false) OR t.cancel_requested THEN UPDATE imbalance.m03_tasks SET state='cancelled',updated_at=clock_timestamp() WHERE id=t.id; CONTINUE; END IF;
 -- Advisory lock serializes all pins/employments of same organization in claims without waiting.
 IF NOT pg_try_advisory_xact_lock(hashtextextended(t.employment_id::text,303)) THEN CONTINUE; END IF;
 IF EXISTS(SELECT 1 FROM imbalance.m03_runs WHERE employment_id=t.employment_id AND state IN('running','reconciliation_required')) THEN CONTINUE; END IF;
 SELECT * INTO p FROM imbalance.m03_execution_pins WHERE id=t.pin_id FOR UPDATE;
 IF NOT FOUND OR NOT imbalance.m03_budget_valid(p.budgets) OR NOT coalesce(imbalance.m03_pin_current(t.pin_id),false) THEN UPDATE imbalance.m03_tasks SET state='failed',updated_at=clock_timestamp() WHERE id=t.id; CONTINUE; END IF;
 IF (SELECT count(*) FROM imbalance.m03_runs r0 JOIN imbalance.m03_execution_pins p0 ON p0.id=r0.pin_id JOIN imbalance.agent_versions v0 ON v0.id=p0.version_id WHERE r0.state IN('running','reconciliation_required') AND v0.creator_id=(SELECT creator_id FROM imbalance.agent_versions WHERE id=p.version_id))>=2 THEN CONTINUE; END IF;
 remaining:=p.budgets;
 FOR u IN SELECT coalesce(usage,reserved) FROM imbalance.m03_runs WHERE pin_id=p.id LOOP remaining:=imbalance.m03_units_add(remaining,u,-1); END LOOP;
 IF NOT imbalance.m03_budget_valid(remaining) OR (remaining->>'maxSeconds')::integer=0 OR (remaining->>'maxComputeSeconds')::integer=0 OR (remaining->>'maxStorageBytes')::integer=0 THEN UPDATE imbalance.m03_tasks SET state='failed',updated_at=clock_timestamp() WHERE id=t.id; CONTINUE; END IF;
 SELECT v.config->'limits' INTO limits FROM imbalance.agent_versions v WHERE v.id=p.version_id;
 -- Every run is bounded by original M02 creator ceilings as well as remaining
 -- M03 lifetime budget. Reserve eight resource CPU-seconds per wall second:
 -- sandbox contract caps CPUs at eight; actual smaller usage only settles on verified receipt.
 dur:=least((remaining->>'maxSeconds')::integer,(remaining->>'maxComputeSeconds')::integer/8,(limits->>'maxSeconds')::integer,900);
 IF dur<1 OR limits IS NULL THEN UPDATE imbalance.m03_tasks SET state='failed',updated_at=clock_timestamp() WHERE id=t.id; CONTINUE; END IF;
 reserved_now:=jsonb_build_object(
 'maxCostMicros',least((remaining->>'maxCostMicros')::bigint,(limits->>'maxCostMicros')::bigint),
 'maxTokens',least((remaining->>'maxTokens')::bigint,(limits->>'maxTokens')::bigint),
 'maxToolCalls',least((remaining->>'maxToolCalls')::bigint,(limits->>'maxToolCalls')::bigint),
 'maxSeconds',dur,'maxComputeSeconds',dur*8,'maxStorageBytes',least((remaining->>'maxStorageBytes')::bigint,1048576));
 INSERT INTO imbalance.m03_runs(task_id,organization_id,employment_id,pin_id,artifact_digest,reserved,deadline_at,lease_until) VALUES(t.id,t.organization_id,t.employment_id,p.id,p.artifact_digest,reserved_now,clock_timestamp()+make_interval(secs=>dur),clock_timestamp()+make_interval(secs=>least(dur,30))) RETURNING * INTO r;
 UPDATE imbalance.m03_tasks SET state='running',attempts=attempts+1,updated_at=clock_timestamp() WHERE id=t.id;
 RETURN jsonb_build_object('runId',r.id,'fence',r.fence,'taskId',t.id,'organizationId',t.organization_id,'employmentId',t.employment_id,'pinId',p.id,'artifactId',p.artifact_id,'artifactDigest',p.artifact_digest,'versionId',p.version_id,'versionFingerprint',p.version_fingerprint,'kind',t.kind,'eventId',t.event_id,'payload',t.payload,'scheduleId',t.schedule_id,'occurrenceAt',t.occurrence_at,'deadlineAt',r.deadline_at,'reserved',r.reserved,'grants',p.grants);
 END LOOP; RETURN NULL;
END $$;
-- Locks task then run everywhere; avoids inverse cancellation/worker lock order.
CREATE FUNCTION imbalance.m03_locked_run(r_id uuid,f uuid,live boolean) RETURNS imbalance.m03_runs LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; t imbalance.m03_tasks%ROWTYPE;
BEGIN
 SELECT * INTO r FROM imbalance.m03_runs WHERE id=r_id AND fence=f;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT * INTO t FROM imbalance.m03_tasks WHERE id=r.task_id FOR UPDATE;
 SELECT * INTO r FROM imbalance.m03_runs WHERE id=r_id AND fence=f FOR UPDATE;
 IF r.state<>'running' OR r.lease_until<=clock_timestamp() OR (live AND (r.deadline_at<=clock_timestamp() OR t.cancel_requested OR NOT coalesce(imbalance.m03_pin_current(r.pin_id),false))) THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 RETURN r;
END $$;
CREATE FUNCTION imbalance.m03_heartbeat(r_id uuid,f uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(r_id,f,true); UPDATE imbalance.m03_runs SET lease_until=least(r.deadline_at,clock_timestamp()+interval '30 seconds') WHERE id=r.id; RETURN true; END $$;
CREATE FUNCTION imbalance.m03_begin_provision(r_id uuid,f uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(r_id,f,true); IF r.provision_started THEN RETURN false; END IF; UPDATE imbalance.m03_runs SET provision_started=true WHERE id=r.id; RETURN true; END $$;
CREATE FUNCTION imbalance.m03_mark_provision(r_id uuid,f uuid,s_id text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(r_id,f,false); IF NOT r.provision_started OR s_id IS NULL OR s_id!~'^[A-Za-z0-9_-]{1,128}$' OR (r.sandbox_id IS NOT NULL AND r.sandbox_id<>s_id) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF; UPDATE imbalance.m03_runs SET sandbox_id=s_id WHERE id=r.id; RETURN true; END $$;
CREATE FUNCTION imbalance.m03_checkpoint_read(r_id uuid,f uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; c imbalance.m03_checkpoints%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(r_id,f,true); SELECT * INTO c FROM imbalance.m03_checkpoints WHERE employment_id=r.employment_id AND pin_id=r.pin_id; IF NOT FOUND THEN RETURN NULL; END IF; RETURN jsonb_build_object('version',c.version,'format',c.format,'state',c.state); END $$;
CREATE FUNCTION imbalance.m03_charge_storage(r imbalance.m03_runs,n bigint) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
BEGIN IF n<0 OR r.storage_used+n>(r.reserved->>'maxStorageBytes')::bigint OR r.storage_used+n>1048576 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF; UPDATE imbalance.m03_runs SET storage_used=storage_used+n WHERE id=r.id; END $$;
CREATE FUNCTION imbalance.m03_checkpoint_write(r_id uuid,f uuid,expected integer,fmt text,body jsonb) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; c imbalance.m03_checkpoints%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(r_id,f,true);
 IF expected IS NULL OR expected<0 OR expected>=2147483646 OR fmt IS NULL OR fmt!~'^[A-Za-z0-9_.-]{1,80}$' OR NOT imbalance.m03_json_bounded(body) OR octet_length(body::text)>65536 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO c FROM imbalance.m03_checkpoints WHERE employment_id=r.employment_id AND pin_id=r.pin_id FOR UPDATE;
 IF coalesce(c.version,0)<>expected OR (c.version IS NOT NULL AND c.format<>fmt) THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_charge_storage(r,octet_length(body::text)+octet_length(fmt));
 INSERT INTO imbalance.m03_checkpoints(employment_id,organization_id,pin_id,format,version,state) VALUES(r.employment_id,r.organization_id,r.pin_id,fmt,expected+1,body)
 ON CONFLICT(employment_id,pin_id) DO UPDATE SET version=excluded.version,state=excluded.state;
 RETURN expected+1;
END $$;
CREATE FUNCTION imbalance.m03_record_progress(r_id uuid,f uuid,i integer,msg text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; prior text;
BEGIN r:=imbalance.m03_locked_run(r_id,f,true); IF i NOT BETWEEN 1 AND 10000 OR msg IS NULL OR octet_length(msg) NOT BETWEEN 1 AND 4096 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT message INTO prior FROM imbalance.m03_progress WHERE run_id=r_id AND ordinal=i; IF FOUND THEN IF prior<>msg THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; RETURN true; END IF;
 IF (SELECT count(*) FROM imbalance.m03_progress WHERE run_id=r_id)>=100 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_charge_storage(r,octet_length(msg)); INSERT INTO imbalance.m03_progress VALUES(r_id,i,msg); RETURN true;
END $$;
CREATE FUNCTION imbalance.m03_submit_deliverable(r_id uuid,f uuid,i integer,n text,body text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; d imbalance.m03_deliverables%ROWTYPE;
BEGIN r:=imbalance.m03_locked_run(r_id,f,true);
 IF i NOT BETWEEN 1 AND 10000 OR n IS NULL OR length(n) NOT BETWEEN 1 AND 100 OR n~'[[:cntrl:]]' OR body IS NULL OR octet_length(body)>65536 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO d FROM imbalance.m03_deliverables WHERE run_id=r_id AND ordinal=i; IF FOUND THEN IF d.name<>n OR d.content<>body THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF; RETURN true; END IF;
 IF (SELECT count(*) FROM imbalance.m03_deliverables WHERE run_id=r_id)>=16 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_charge_storage(r,octet_length(n)+octet_length(body)); INSERT INTO imbalance.m03_deliverables(run_id,ordinal,name,content,digest) VALUES(r_id,i,n,body,encode(sha256(convert_to(body,'UTF8')),'hex')); RETURN true;
END $$;
CREATE FUNCTION imbalance.m03_finish(r_id uuid,f uuid,outcome text,used jsonb,proof jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; t imbalance.m03_tasks%ROWTYPE; clean boolean; terminal text;
BEGIN
 r:=imbalance.m03_locked_run(r_id,f,false);
 IF outcome NOT IN('submitted','failed','cancelled','reconciliation_required') OR proof IS NULL OR jsonb_typeof(proof)<>'object'
 OR NOT(proof ?& ARRAY['sandboxId','cleanupConfirmed','exitCode']) OR proof-ARRAY['sandboxId','cleanupConfirmed','exitCode']<>'{}'::jsonb OR jsonb_typeof(proof->'cleanupConfirmed')<>'boolean'
 OR jsonb_typeof(proof->'sandboxId') NOT IN('null','string') OR jsonb_typeof(proof->'exitCode') NOT IN('null','number') OR octet_length(proof::text)>4096 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF (proof->>'sandboxId') IS DISTINCT FROM r.sandbox_id THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 clean:=(proof->>'cleanupConfirmed')::boolean;
 terminal:=outcome;
 IF r.provision_started AND (r.sandbox_id IS NULL OR NOT clean) THEN terminal:='reconciliation_required'; END IF;
 IF terminal<>'reconciliation_required' THEN
  IF NOT imbalance.m03_budget_valid(used) OR NOT imbalance.m03_units_le(used,r.reserved) OR (used->>'maxStorageBytes')::bigint<r.storage_used THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  IF outcome='submitted' AND (NOT r.provision_started OR NOT clean OR proof->>'exitCode' IS DISTINCT FROM '0' OR NOT EXISTS(SELECT 1 FROM imbalance.m03_deliverables WHERE run_id=r.id)) THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 END IF;
 SELECT * INTO t FROM imbalance.m03_tasks WHERE id=r.task_id;
 IF terminal='submitted' AND (t.cancel_requested OR NOT coalesce(imbalance.m03_pin_current(r.pin_id),false)) THEN terminal:='cancelled'; END IF;
 UPDATE imbalance.m03_runs SET state=terminal,usage=CASE WHEN terminal='reconciliation_required' THEN NULL ELSE used END,cleanup_confirmed=clean,receipt=proof WHERE id=r.id;
 UPDATE imbalance.m03_tasks SET state=terminal,updated_at=clock_timestamp() WHERE id=r.task_id; RETURN true;
END $$;
CREATE FUNCTION imbalance.m03_recover() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE t imbalance.m03_tasks%ROWTYPE; r imbalance.m03_runs%ROWTYPE; n integer:=0; terminal text;
BEGIN
 FOR t IN SELECT t0.* FROM imbalance.m03_tasks t0 WHERE state='running' AND EXISTS(SELECT 1 FROM imbalance.m03_runs r0 WHERE r0.task_id=t0.id AND r0.state='running' AND r0.lease_until<=clock_timestamp()) ORDER BY id LIMIT 32 FOR UPDATE SKIP LOCKED LOOP
 SELECT * INTO r FROM imbalance.m03_runs WHERE task_id=t.id AND state='running' AND lease_until<=clock_timestamp() FOR UPDATE;
 IF NOT FOUND THEN CONTINUE; END IF;
 IF r.provision_started THEN terminal:='reconciliation_required'; ELSE terminal:='failed'; END IF;
 UPDATE imbalance.m03_runs SET state=terminal,usage=CASE WHEN r.provision_started THEN NULL ELSE jsonb_set(imbalance.m03_zero_units(),'{maxStorageBytes}',to_jsonb(r.storage_used)) END WHERE id=r.id;
 UPDATE imbalance.m03_tasks SET state=CASE WHEN r.provision_started THEN terminal WHEN t.cancel_requested OR NOT coalesce(imbalance.m03_pin_current(t.pin_id),false) THEN 'cancelled' WHEN t.attempts<3 THEN 'queued' ELSE 'failed' END,
 available_at=clock_timestamp()+make_interval(secs=>least(60,5*t.attempts)),updated_at=clock_timestamp() WHERE id=t.id; n:=n+1;
 END LOOP; RETURN n;
END $$;
-- External effects currently unsupported. Neither SDK nor worker can claim approval
-- by submitting its own digest, usage or receipt. Add verified adapters separately.
CREATE FUNCTION imbalance.m03_reserve_effect(r_id uuid,f uuid,i integer,kind text,args jsonb,units jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m03_locked_run(r_id,f,true); RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END $$;
CREATE FUNCTION imbalance.m03_settle_effect(r_id uuid,f uuid,i integer,outcome text,used jsonb,proof text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m03_locked_run(r_id,f,false); RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END $$;

-- Explicit allowlists; role setup required from migration environment.
REVOKE ALL ON imbalance.m03_tasks,imbalance.m03_schedules,imbalance.m03_runs,imbalance.m03_checkpoints,imbalance.m03_progress,imbalance.m03_deliverables FROM PUBLIC,imbalance_app;
REVOKE ALL ON FUNCTION imbalance.m03_json_bounded(jsonb),imbalance.m03_units_add(jsonb,jsonb,integer),imbalance.m03_units_le(jsonb,jsonb),imbalance.m03_zero_units(),imbalance.m03_task_json(imbalance.m03_tasks),imbalance.m03_schedule_json(imbalance.m03_schedules),imbalance.m03_insert_task(uuid,uuid,uuid,uuid,text,jsonb,uuid,timestamptz),imbalance.m03_locked_run(uuid,uuid,boolean),imbalance.m03_charge_storage(imbalance.m03_runs,bigint),imbalance.m03_enqueue(uuid,uuid,uuid,uuid,text,jsonb),imbalance.m03_list_tasks(uuid,uuid),imbalance.m03_task_detail(uuid,uuid,uuid),imbalance.m03_cancel(uuid,uuid,uuid),imbalance.m03_schedule(uuid,uuid,uuid,uuid,timestamptz,integer,jsonb),imbalance.m03_list_schedules(uuid,uuid),imbalance.m03_cancel_schedule(uuid,uuid,uuid),imbalance.m03_tick(),imbalance.m03_claim(),imbalance.m03_heartbeat(uuid,uuid),imbalance.m03_begin_provision(uuid,uuid),imbalance.m03_mark_provision(uuid,uuid,text),imbalance.m03_checkpoint_read(uuid,uuid),imbalance.m03_checkpoint_write(uuid,uuid,integer,text,jsonb),imbalance.m03_record_progress(uuid,uuid,integer,text),imbalance.m03_submit_deliverable(uuid,uuid,integer,text,text),imbalance.m03_finish(uuid,uuid,text,jsonb,jsonb),imbalance.m03_recover(),imbalance.m03_reserve_effect(uuid,uuid,integer,text,jsonb,jsonb),imbalance.m03_settle_effect(uuid,uuid,integer,text,jsonb,text) FROM PUBLIC,imbalance_app,imbalance_worker;
GRANT EXECUTE ON FUNCTION imbalance.m03_enqueue(uuid,uuid,uuid,uuid,text,jsonb),imbalance.m03_list_tasks(uuid,uuid),imbalance.m03_task_detail(uuid,uuid,uuid),imbalance.m03_cancel(uuid,uuid,uuid),imbalance.m03_schedule(uuid,uuid,uuid,uuid,timestamptz,integer,jsonb),imbalance.m03_list_schedules(uuid,uuid),imbalance.m03_cancel_schedule(uuid,uuid,uuid) TO imbalance_app;
GRANT USAGE ON SCHEMA imbalance TO imbalance_worker;
GRANT EXECUTE ON FUNCTION imbalance.m03_tick(),imbalance.m03_claim(),imbalance.m03_heartbeat(uuid,uuid),imbalance.m03_begin_provision(uuid,uuid),imbalance.m03_mark_provision(uuid,uuid,text),imbalance.m03_checkpoint_read(uuid,uuid),imbalance.m03_checkpoint_write(uuid,uuid,integer,text,jsonb),imbalance.m03_record_progress(uuid,uuid,integer,text),imbalance.m03_submit_deliverable(uuid,uuid,integer,text,text),imbalance.m03_finish(uuid,uuid,text,jsonb,jsonb),imbalance.m03_recover(),imbalance.m03_reserve_effect(uuid,uuid,integer,text,jsonb,jsonb),imbalance.m03_settle_effect(uuid,uuid,integer,text,jsonb,text) TO imbalance_worker;
