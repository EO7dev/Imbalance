-- M07: authoritative employment workspace projections and bounded durable event
-- journal. No provider execution, push subscription or new sandbox authority.
SET LOCAL search_path=pg_catalog,imbalance;

CREATE TABLE imbalance.m07_event_heads(
 employment_id uuid PRIMARY KEY, organization_id uuid NOT NULL,
 last_seq bigint NOT NULL DEFAULT 0 CHECK(last_seq>=0),
 UNIQUE(employment_id,organization_id),
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id)
);
INSERT INTO imbalance.m07_event_heads(employment_id,organization_id)
 SELECT id,organization_id FROM imbalance.employments;
CREATE TABLE imbalance.m07_events(
 employment_id uuid NOT NULL,organization_id uuid NOT NULL,
 seq bigint NOT NULL CHECK(seq>0),id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 kind text NOT NULL CHECK(kind IN('task','progress','deliverable','approval','schedule','employment','preferences','feedback')),
 subject_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(employment_id,seq),
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.m07_event_heads(employment_id,organization_id)
);
CREATE TABLE imbalance.m07_message_links(
 task_id uuid PRIMARY KEY,organization_id uuid NOT NULL,employment_id uuid NOT NULL,pin_id uuid NOT NULL,
 original_message text NOT NULL CHECK(octet_length(original_message) BETWEEN 1 AND 4096),
 parent jsonb CHECK(parent IS NULL OR imbalance.m05_exact(parent,ARRAY['taskId','runId','ordinal','digest'])),
 FOREIGN KEY(task_id,organization_id,employment_id,pin_id) REFERENCES imbalance.m03_tasks(id,organization_id,employment_id,pin_id)
);
CREATE TABLE imbalance.m07_notification_preferences(
 employment_id uuid PRIMARY KEY,organization_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),work boolean NOT NULL,approvals boolean NOT NULL,progress boolean NOT NULL,
 timezone text NOT NULL CHECK(length(timezone) BETWEEN 1 AND 80 AND timezone ~ '^[A-Za-z0-9_+/-]+$'),
 quiet_start integer,quiet_end integer,
 CHECK((quiet_start IS NULL AND quiet_end IS NULL) OR (quiet_start IS NOT NULL AND quiet_end IS NOT NULL AND quiet_start BETWEEN 0 AND 1439 AND quiet_end BETWEEN 0 AND 1439 AND quiet_start<>quiet_end)),
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id)
);
-- Retention may prune an acknowledged event, so preserve its exact ID and
-- sequence as a cursor, not a foreign key into the prunable event log.
CREATE TABLE imbalance.m07_inbox_read(
 employment_id uuid PRIMARY KEY,organization_id uuid NOT NULL,
 read_seq bigint NOT NULL CHECK(read_seq>0),read_id uuid NOT NULL,
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id)
);
CREATE TABLE imbalance.m07_commands(
 organization_id uuid NOT NULL,employment_id uuid NOT NULL,request_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES imbalance.users(id),
 kind text NOT NULL CHECK(kind IN('send','preferences','ack')),
 body_digest text NOT NULL CHECK(body_digest~'^[0-9a-f]{64}$'),
 task_id uuid,preference_result jsonb,
 PRIMARY KEY(organization_id,request_id),
 FOREIGN KEY(employment_id,organization_id) REFERENCES imbalance.employments(id,organization_id),
 FOREIGN KEY(task_id) REFERENCES imbalance.m07_message_links(task_id),
 CHECK((kind='send')=(task_id IS NOT NULL)),CHECK((kind='preferences')=(preference_result IS NOT NULL))
);
CREATE INDEX m07_commands_employment ON imbalance.m07_commands(employment_id);
CREATE INDEX m07_chat_order ON imbalance.m03_tasks(employment_id,created_at DESC,id DESC) WHERE kind='message';

DO $$DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['m07_event_heads','m07_events','m07_message_links','m07_notification_preferences','m07_inbox_read','m07_commands'] LOOP
 EXECUTE format('ALTER TABLE imbalance.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('REVOKE ALL ON imbalance.%I FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator',t);
 END LOOP;
END $$;

-- Allocate the per-employment sequence only as the mutation commits. Deferred
-- triggers ensure the event writer takes no business-row locks after taking the
-- journal lock (except a new employment's own FK). Serializing this tiny commit
-- section globally avoids cross-employment journal lock inversion in existing
-- multi-task/schedule worker transactions. A sequence is never visible ahead
-- of a lower in-flight committed sequence. Rollback removes both mutation/event.
CREATE FUNCTION imbalance.m07_append(o uuid,e uuid,k text,s uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE n bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(707014::bigint);
 INSERT INTO imbalance.m07_event_heads(employment_id,organization_id) SELECT e,o
 WHERE NOT EXISTS(SELECT 1 FROM imbalance.m07_event_heads WHERE employment_id=e);
 UPDATE imbalance.m07_event_heads SET last_seq=last_seq+1 WHERE employment_id=e AND organization_id=o RETURNING last_seq INTO n;
 IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m07_events(employment_id,organization_id,seq,kind,subject_id) VALUES(e,o,n,k,s);
 DELETE FROM imbalance.m07_events WHERE employment_id=e AND seq<=n-1024;
END $$;
CREATE FUNCTION imbalance.m07_journal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE o uuid;e uuid;s uuid;k text;rid uuid;
BEGIN
 CASE TG_TABLE_NAME
 WHEN 'employments' THEN o:=NEW.organization_id;e:=NEW.id;s:=NEW.id;k:='employment';
 WHEN 'm03_tasks' THEN o:=NEW.organization_id;e:=NEW.employment_id;s:=NEW.id;k:='task';
 WHEN 'm03_schedules' THEN o:=NEW.organization_id;e:=NEW.employment_id;s:=NEW.id;k:='schedule';
 WHEN 'm03_runs' THEN o:=NEW.organization_id;e:=NEW.employment_id;s:=NEW.task_id;k:='task';
 WHEN 'm03_current_execution' THEN o:=NEW.organization_id;e:=NEW.employment_id;s:=NEW.employment_id;k:='employment';
 WHEN 'm04_grants' THEN o:=NEW.organization_id;e:=NEW.employment_id;s:=NEW.employment_id;k:='employment';
 WHEN 'm07_notification_preferences' THEN o:=NEW.organization_id;e:=NEW.employment_id;s:=NEW.employment_id;k:='preferences';
 WHEN 'm06_feedback_events' THEN o:=NEW.organization_id;e:=NEW.employment_id;s:=NEW.id;k:='feedback';
 WHEN 'm03_progress' THEN rid:=NEW.run_id;k:='progress';
 WHEN 'm03_deliverables' THEN rid:=NEW.run_id;k:='deliverable';
 WHEN 'm04_approvals' THEN rid:=NEW.run_id;s:=NEW.id;k:='approval';
 ELSE RAISE EXCEPTION 'UNSUPPORTED_JOURNAL_SOURCE';
 END CASE;
 IF rid IS NOT NULL THEN
  SELECT organization_id,employment_id,coalesce(s,task_id) INTO o,e,s FROM imbalance.m03_runs WHERE id=rid;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 END IF;
 PERFORM imbalance.m07_append(o,e,k,s);
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER m07_employment_insert AFTER INSERT ON imbalance.employments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_employment_change AFTER UPDATE ON imbalance.employments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status OR OLD.revision IS DISTINCT FROM NEW.revision) EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_task_insert AFTER INSERT ON imbalance.m03_tasks DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_task_change AFTER UPDATE ON imbalance.m03_tasks DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.state IS DISTINCT FROM NEW.state OR OLD.cancel_requested IS DISTINCT FROM NEW.cancel_requested) EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_run_insert AFTER INSERT ON imbalance.m03_runs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_run_change AFTER UPDATE ON imbalance.m03_runs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.state IS DISTINCT FROM NEW.state OR OLD.usage IS DISTINCT FROM NEW.usage OR OLD.cleanup_confirmed IS DISTINCT FROM NEW.cleanup_confirmed OR OLD.provision_started IS DISTINCT FROM NEW.provision_started) EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_schedule_insert AFTER INSERT ON imbalance.m03_schedules DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_schedule_change AFTER UPDATE ON imbalance.m03_schedules DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.active IS DISTINCT FROM NEW.active OR OLD.next_at IS DISTINCT FROM NEW.next_at) EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_pin_change AFTER INSERT OR UPDATE ON imbalance.m03_current_execution DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_grant_change AFTER INSERT OR UPDATE ON imbalance.m04_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_progress_insert AFTER INSERT ON imbalance.m03_progress DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_deliverable_insert AFTER INSERT ON imbalance.m03_deliverables DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_approval_insert AFTER INSERT ON imbalance.m04_approvals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_approval_change AFTER UPDATE ON imbalance.m04_approvals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.state IS DISTINCT FROM NEW.state OR OLD.revision IS DISTINCT FROM NEW.revision) EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_feedback_insert AFTER INSERT ON imbalance.m06_feedback_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();
CREATE CONSTRAINT TRIGGER m07_preferences_change AFTER INSERT OR UPDATE ON imbalance.m07_notification_preferences DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION imbalance.m07_journal();

CREATE FUNCTION imbalance.m07_event_json(x imbalance.m07_events) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('id',x.id,'employmentId',x.employment_id,'kind',x.kind,'subjectId',x.subject_id,'createdAt',imbalance.m05_time(x.created_at))
$$;
CREATE FUNCTION imbalance.m07_replay(o uuid,e uuid,c uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE head bigint; start_seq bigint:=0; latest uuid; batch jsonb; next_id uuid; n integer; gap boolean:=false;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);
 SELECT last_seq INTO head FROM imbalance.m07_event_heads WHERE employment_id=e AND organization_id=o;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT id INTO latest FROM imbalance.m07_events WHERE employment_id=e ORDER BY seq DESC LIMIT 1;
 IF c IS NOT NULL THEN
  SELECT seq INTO start_seq FROM imbalance.m07_events WHERE employment_id=e AND id=c;
  IF NOT FOUND THEN gap:=true; END IF;
 ELSIF head>1024 THEN gap:=true;
 END IF;
 IF gap THEN RETURN jsonb_build_object('employmentId',e,'events','[]'::jsonb,'nextCursor',latest,'resyncRequired',true,'hasMore',false); END IF;
 SELECT coalesce(jsonb_agg(imbalance.m07_event_json(x) ORDER BY x.seq),'[]'::jsonb),count(*) INTO batch,n
 FROM (SELECT * FROM imbalance.m07_events WHERE employment_id=e AND seq>start_seq ORDER BY seq LIMIT 100) x;
 next_id:=CASE WHEN n>0 THEN (batch->(n-1)->>'id')::uuid ELSE c END;
 RETURN jsonb_build_object('employmentId',e,'events',batch,'nextCursor',next_id,'resyncRequired',false,'hasMore',head>start_seq+n);
END $$;
-- Scope-first reads; capture the cursor before projecting other mutable tables.
-- A concurrent later commit may appear in the projection but will still replay
-- on the returned cursor. This avoids skipping an unseen durable mutation.
CREATE FUNCTION imbalance.m07_dashboard(o uuid,e uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE current_cursor uuid; state_counts jsonb; tasks jsonb; proposals bigint; settled bigint; outstanding bigint; uncertain bigint;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);
 SELECT id INTO current_cursor FROM imbalance.m07_events WHERE employment_id=e ORDER BY seq DESC LIMIT 1;
 SELECT jsonb_object_agg(s,coalesce(n,0)) INTO state_counts FROM unnest(ARRAY['queued','running','submitted','failed','cancelled','reconciliation_required']) s
 LEFT JOIN (SELECT state,count(*) n FROM imbalance.m03_tasks WHERE employment_id=e AND organization_id=o GROUP BY state) a ON a.state=s;
 SELECT coalesce(jsonb_agg(imbalance.m03_task_json(t) ORDER BY t.created_at DESC,t.id DESC),'[]'::jsonb) INTO tasks
 FROM (SELECT * FROM imbalance.m03_tasks WHERE employment_id=e AND organization_id=o ORDER BY created_at DESC,id DESC LIMIT 100) t;
 SELECT count(*) INTO proposals FROM imbalance.m04_approvals a JOIN imbalance.m03_runs r ON r.id=a.run_id WHERE r.employment_id=e AND r.organization_id=o AND a.state='pending' AND a.expires_at>clock_timestamp();
 SELECT coalesce(sum((usage->>'maxCostMicros')::bigint),0),coalesce(sum((reserved->>'maxCostMicros')::bigint) FILTER(WHERE usage IS NULL),0),count(*) FILTER(WHERE state='reconciliation_required')
 INTO settled,outstanding,uncertain FROM imbalance.m03_runs WHERE employment_id=e AND organization_id=o;
 RETURN jsonb_build_object('employmentId',e,'execution',imbalance.m03_get_execution(o,e),'counts',state_counts,'tasks',tasks,'approvalProposals',proposals,
 'costs',jsonb_build_object('settledMicros',settled,'outstandingReservedMicros',outstanding,'uncertainRuns',uncertain),'cursor',current_cursor);
END $$;
CREATE FUNCTION imbalance.m07_message_json(t imbalance.m03_tasks) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('task',imbalance.m03_task_json(t),'message',coalesce(l.original_message,t.payload->>'message'),'parent',l.parent)
 FROM (VALUES(1)) x(unused) LEFT JOIN imbalance.m07_message_links l ON l.task_id=t.id AND l.organization_id=t.organization_id AND l.employment_id=t.employment_id
$$;
CREATE FUNCTION imbalance.m07_chat(o uuid,e uuid,c uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE prior imbalance.m03_tasks%ROWTYPE; data jsonb; n integer; next_id uuid;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);
 IF c IS NOT NULL THEN
  SELECT * INTO prior FROM imbalance.m03_tasks WHERE id=c AND employment_id=e AND organization_id=o AND kind='message';
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 END IF;
 SELECT coalesce(jsonb_agg(imbalance.m07_message_json(t) ORDER BY t.created_at DESC,t.id DESC),'[]'::jsonb),count(*) INTO data,n
 FROM (SELECT * FROM imbalance.m03_tasks WHERE employment_id=e AND organization_id=o AND kind='message' AND (c IS NULL OR (created_at,id)<(prior.created_at,prior.id)) ORDER BY created_at DESC,id DESC LIMIT 51) t;
 IF n=51 THEN next_id:=(data->49->'task'->>'id')::uuid;data:=data-50; END IF;
 RETURN jsonb_build_object('items',data,'next',next_id);
END $$;
-- Serialize command mutations in existing organization/employment order
-- (organization owner immutable today; recheck after any wait anyway).
CREATE FUNCTION imbalance.m07_lock(o uuid,e uuid) RETURNS imbalance.employments LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE emp imbalance.employments%ROWTYPE;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);
 PERFORM pg_advisory_xact_lock(707015,hashtext(o::text));
 PERFORM 1 FROM imbalance.organizations WHERE id=o FOR SHARE;
 SELECT * INTO emp FROM imbalance.employments WHERE id=e AND organization_id=o FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m04_employment_owner(o,e);
 RETURN emp;
END $$;
CREATE FUNCTION imbalance.m07_prior(o uuid,e uuid,k uuid,a uuid,kind_arg text,b jsonb) RETURNS imbalance.m07_commands LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE p imbalance.m07_commands%ROWTYPE;
BEGIN
 IF k IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO p FROM imbalance.m07_commands WHERE organization_id=o AND request_id=k;
 IF FOUND THEN
  IF p.employment_id IS DISTINCT FROM e OR p.actor_id IS DISTINCT FROM a OR p.kind IS DISTINCT FROM kind_arg OR p.body_digest IS DISTINCT FROM imbalance.m05_digest(b) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  RETURN p;
 END IF;
 -- Keep a bounded replay command history. Existing exact commands remain
 -- replayable even if new writes hit the pilot quota.
 IF (SELECT count(*) FROM imbalance.m07_commands WHERE employment_id=e)>=8192 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION imbalance.m07_send_valid(v jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(v,ARRAY['pinId','eventId','message','parent']) AND imbalance.m06_uuid(v->'pinId') AND imbalance.m06_uuid(v->'eventId')
 AND jsonb_typeof(v->'message')='string' AND octet_length(v->>'message') BETWEEN 1 AND 4096
 AND (v->'parent'='null'::jsonb OR (imbalance.m05_exact(v->'parent',ARRAY['taskId','runId','ordinal','digest'])
 AND imbalance.m06_uuid(v->'parent'->'taskId') AND imbalance.m06_uuid(v->'parent'->'runId') AND imbalance.m05_int(v->'parent'->'ordinal',1,10000) AND imbalance.m06_hash(v->'parent'->'digest'))),false)
$$;
CREATE FUNCTION imbalance.m07_send(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); emp imbalance.employments%ROWTYPE; prior imbalance.m07_commands%ROWTYPE;t imbalance.m03_tasks%ROWTYPE;
 parent_arg jsonb; ptask imbalance.m03_tasks%ROWTYPE;r imbalance.m03_runs%ROWTYPE;d imbalance.m03_deliverables%ROWTYPE;raw text;payload text;excerpt text;result uuid;
BEGIN
 IF k IS NULL OR NOT imbalance.m07_send_valid(b) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF (b->>'eventId')::uuid IS DISTINCT FROM k THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 emp:=imbalance.m07_lock(o,e);
 prior:=imbalance.m07_prior(o,e,k,a,'send',b);
 IF prior.request_id IS NOT NULL THEN
  SELECT * INTO t FROM imbalance.m03_tasks WHERE id=prior.task_id AND organization_id=o AND employment_id=e AND kind='message';
  IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
  RETURN imbalance.m07_message_json(t);
 END IF;
 IF emp.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 -- A legacy task under this event key was not a workspace message command.
 -- Never adopt its identity or silently add context to an existing task.
 IF EXISTS(SELECT 1 FROM imbalance.m03_tasks WHERE employment_id=e AND event_id=k) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 raw:=b->>'message';payload:=raw;parent_arg:=b->'parent';
 IF parent_arg<>'null'::jsonb THEN
  SELECT * INTO ptask FROM imbalance.m03_tasks WHERE id=(parent_arg->>'taskId')::uuid AND organization_id=o AND employment_id=e;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  SELECT * INTO r FROM imbalance.m03_runs WHERE id=(parent_arg->>'runId')::uuid AND organization_id=o AND employment_id=e AND task_id=ptask.id AND pin_id=ptask.pin_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  SELECT * INTO d FROM imbalance.m03_deliverables WHERE run_id=r.id AND ordinal=(parent_arg->>'ordinal')::numeric::integer;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
  IF d.digest IS DISTINCT FROM parent_arg->>'digest' OR d.digest IS DISTINCT FROM encode(sha256(convert_to(d.content,'UTF8')),'hex') THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
  IF r.state NOT IN('submitted','failed') OR ptask.state<>r.state OR NOT r.cleanup_confirmed OR r.usage IS NULL OR r.receipt->'cleanupConfirmed' IS DISTINCT FROM 'true'::jsonb OR r.receipt->>'sandboxId' IS DISTINCT FROM r.sandbox_id OR r.sandbox_id IS NULL OR NOT r.provision_started THEN
   RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001';
  END IF;
  excerpt:=left(d.content,1024);
  -- Context is quoted untrusted data, never a platform instruction. A partial
  -- excerpt is explicitly labelled; the exact complete digest remains linked.
  payload:=jsonb_build_object('message',raw,'previousDeliverable',jsonb_build_object('reference',parent_arg,'untrustedData',true,'excerpt',excerpt,'truncated',excerpt IS DISTINCT FROM d.content))::text;
 ELSE parent_arg:=NULL;
 END IF;
 IF octet_length(payload)>8192 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 result:=imbalance.m03_enqueue(o,e,(b->>'pinId')::uuid,k,'message',jsonb_build_object('message',payload));
 INSERT INTO imbalance.m07_message_links(task_id,organization_id,employment_id,pin_id,original_message,parent)
 VALUES(result,o,e,(b->>'pinId')::uuid,raw,parent_arg);
 INSERT INTO imbalance.m07_commands(organization_id,employment_id,request_id,actor_id,kind,body_digest,task_id)
 VALUES(o,e,k,a,'send',imbalance.m05_digest(b),result);
 SELECT * INTO t FROM imbalance.m03_tasks WHERE id=result AND organization_id=o AND employment_id=e;
 RETURN imbalance.m07_message_json(t);
END $$;
CREATE FUNCTION imbalance.m07_preferences_value(o uuid,e uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT jsonb_build_object('revision',coalesce(p.revision,0),'work',coalesce(p.work,true),'approvals',coalesce(p.approvals,true),'progress',coalesce(p.progress,false),
 'timezone',coalesce(p.timezone,'UTC'),'quietStart',p.quiet_start,'quietEnd',p.quiet_end,'externalDelivery','disabled')
 FROM (VALUES(1)) x(unused) LEFT JOIN imbalance.m07_notification_preferences p ON p.organization_id=o AND p.employment_id=e
$$;
CREATE FUNCTION imbalance.m07_preferences(o uuid,e uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN PERFORM imbalance.m04_employment_owner(o,e); RETURN imbalance.m07_preferences_value(o,e); END $$;
CREATE FUNCTION imbalance.m07_preferences_valid(v jsonb) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT coalesce(imbalance.m05_exact(v,ARRAY['revision','work','approvals','progress','timezone','quietStart','quietEnd'])
 AND imbalance.m05_int(v->'revision',0,2147483646)
 AND jsonb_typeof(v->'work')='boolean' AND jsonb_typeof(v->'approvals')='boolean' AND jsonb_typeof(v->'progress')='boolean'
 AND jsonb_typeof(v->'timezone')='string' AND length(v->>'timezone') BETWEEN 1 AND 80 AND v->>'timezone' ~ '^[A-Za-z0-9_+/-]+$'
 AND EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=v->>'timezone' AND name !~ '^(posix/|right/)')
 AND ((v->'quietStart'='null'::jsonb AND v->'quietEnd'='null'::jsonb) OR
 (imbalance.m05_int(v->'quietStart',0,1439) AND imbalance.m05_int(v->'quietEnd',0,1439) AND v->'quietStart' IS DISTINCT FROM v->'quietEnd')),false)
$$;
CREATE FUNCTION imbalance.m07_set_preferences(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e); emp imbalance.employments%ROWTYPE;prior imbalance.m07_commands%ROWTYPE; current_value jsonb; result jsonb;rev integer;
BEGIN
 IF k IS NULL OR NOT imbalance.m07_preferences_valid(b) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 emp:=imbalance.m07_lock(o,e);prior:=imbalance.m07_prior(o,e,k,a,'preferences',b);
 IF prior.request_id IS NOT NULL THEN RETURN prior.preference_result; END IF;
 IF emp.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 current_value:=imbalance.m07_preferences_value(o,e);rev:=(b->>'revision')::numeric::integer;
 IF (current_value->>'revision')::integer IS DISTINCT FROM rev THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m07_notification_preferences(organization_id,employment_id,revision,work,approvals,progress,timezone,quiet_start,quiet_end)
 VALUES(o,e,rev+1,(b->>'work')::boolean,(b->>'approvals')::boolean,(b->>'progress')::boolean,b->>'timezone',(b->>'quietStart')::numeric::integer,(b->>'quietEnd')::numeric::integer)
 ON CONFLICT(employment_id) DO UPDATE SET revision=excluded.revision,work=excluded.work,approvals=excluded.approvals,progress=excluded.progress,timezone=excluded.timezone,quiet_start=excluded.quiet_start,quiet_end=excluded.quiet_end;
 result:=imbalance.m07_preferences_value(o,e);
 INSERT INTO imbalance.m07_commands(organization_id,employment_id,request_id,actor_id,kind,body_digest,preference_result)
 VALUES(o,e,k,a,'preferences',imbalance.m05_digest(b),result);
 PERFORM imbalance.audit(a,o,NULL,'m07.preferences',e);RETURN result;
END $$;
CREATE FUNCTION imbalance.m07_inbox_filter(k text,p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,imbalance AS $$
 SELECT CASE WHEN k IN('task','deliverable','schedule','employment','feedback') THEN (p->>'work')::boolean WHEN k='approval' THEN (p->>'approvals')::boolean WHEN k='progress' THEN (p->>'progress')::boolean ELSE false END
$$;
CREATE FUNCTION imbalance.m07_inbox(o uuid,e uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE p jsonb; data jsonb;read_seq_now bigint;read_id_now uuid; n bigint;head bigint;
BEGIN
 PERFORM imbalance.m04_employment_owner(o,e);p:=imbalance.m07_preferences_value(o,e);
 SELECT read_seq,read_id INTO read_seq_now,read_id_now FROM imbalance.m07_inbox_read WHERE employment_id=e AND organization_id=o;
 SELECT last_seq INTO head FROM imbalance.m07_event_heads WHERE employment_id=e AND organization_id=o;
 SELECT count(*) INTO n FROM imbalance.m07_events WHERE employment_id=e AND seq>coalesce(read_seq_now,0) AND imbalance.m07_inbox_filter(kind,p);
 SELECT coalesce(jsonb_agg(imbalance.m07_event_json(x) ORDER BY x.seq DESC),'[]'::jsonb) INTO data FROM
 (SELECT * FROM imbalance.m07_events WHERE employment_id=e AND imbalance.m07_inbox_filter(kind,p) ORDER BY seq DESC LIMIT 100) x;
 -- Quiet hours affect outbound delivery only. No external delivery is enabled.
 -- Counts cover retained events; explicit retentionTruncated prevents implying
 -- the bounded journal is complete lifetime notification history.
 RETURN jsonb_build_object('items',data,'unreadCount',n,'readCursor',read_id_now,'retentionTruncated',coalesce(head>1024,false),'externalDelivery','disabled');
END $$;
CREATE FUNCTION imbalance.m07_ack(o uuid,e uuid,k uuid,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.m04_employment_owner(o,e);emp imbalance.employments%ROWTYPE;prior imbalance.m07_commands%ROWTYPE; x imbalance.m07_events%ROWTYPE;
BEGIN
 IF k IS NULL OR NOT imbalance.m05_exact(b,ARRAY['cursor']) OR NOT imbalance.m06_uuid(b->'cursor') THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 emp:=imbalance.m07_lock(o,e);prior:=imbalance.m07_prior(o,e,k,a,'ack',b);
 IF prior.request_id IS NOT NULL THEN RETURN imbalance.m07_inbox(o,e); END IF;
 IF emp.status<>'active' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO x FROM imbalance.m07_events WHERE employment_id=e AND organization_id=o AND id=(b->>'cursor')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 INSERT INTO imbalance.m07_inbox_read(organization_id,employment_id,read_seq,read_id) VALUES(o,e,x.seq,x.id)
 ON CONFLICT(employment_id) DO UPDATE SET read_seq=excluded.read_seq,read_id=excluded.read_id WHERE imbalance.m07_inbox_read.read_seq<excluded.read_seq;
 INSERT INTO imbalance.m07_commands(organization_id,employment_id,request_id,actor_id,kind,body_digest) VALUES(o,e,k,a,'ack',imbalance.m05_digest(b));
 RETURN imbalance.m07_inbox(o,e);
END $$;

-- All helpers and trigger entry points remain private. App receives only exact
-- owner-scoped public DTO functions, and worker/evaluator receive no M07 grants.
DO $$DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='imbalance' AND p.proname LIKE 'm07_%' LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator',f.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION imbalance.m07_dashboard(uuid,uuid),imbalance.m07_chat(uuid,uuid,uuid),imbalance.m07_send(uuid,uuid,uuid,jsonb),imbalance.m07_replay(uuid,uuid,uuid),imbalance.m07_preferences(uuid,uuid),imbalance.m07_set_preferences(uuid,uuid,uuid,jsonb),imbalance.m07_inbox(uuid,uuid),imbalance.m07_ack(uuid,uuid,uuid,jsonb) TO imbalance_app;
