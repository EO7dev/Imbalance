-- M05 correction: protect applicable portable and local lesson candidates
-- from equally tagged memory saturation. Preserve migration 011, all existing
-- authority, result bounds, accounting, receipt and revocation checks.
SET LOCAL search_path=pg_catalog,imbalance;
CREATE OR REPLACE FUNCTION imbalance.m05_retrieval_candidates(rid uuid,f uuid,i integer,b jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; x imbalance.m05_retrievals%ROWTYPE; pin imbalance.m05_run_pins%ROWTYPE;
 cap integer; budget integer; result jsonb; cnt integer; total bigint; memory_ids uuid[]; lesson_ids uuid[]; transfer_ids uuid[]; truncated boolean;
BEGIN
 r:=imbalance.m03_locked_run(rid,f,true);
 IF NOT r.provision_started OR r.sandbox_id IS NULL THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 IF i IS NULL OR i NOT BETWEEN 1 AND 512 OR NOT imbalance.m05_exact(b,ARRAY['query','tags','context','byteBudget','limit'])
 OR NOT imbalance.m05_text(b->'query',512) OR NOT imbalance.m05_tags(b->'tags') OR NOT imbalance.m05_context(b->'context')
 OR NOT imbalance.m05_int(b->'byteBudget',256,8192) OR NOT imbalance.m05_int(b->'limit',1,16) THEN
 RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 budget:=(b->>'byteBudget')::numeric::integer; cap:=least(16384,(r.reserved->>'maxTokens')::integer/2);
 PERFORM imbalance.m05_lock();
 r:=imbalance.m03_locked_run(rid,f,true);
 SELECT * INTO pin FROM imbalance.m05_run_pins WHERE run_id=rid;
 SELECT * INTO x FROM imbalance.m05_retrievals WHERE run_id=rid AND ordinal=i;
 IF FOUND THEN
  IF x.request IS DISTINCT FROM b THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  IF NOT imbalance.m05_receipt_current(r,x) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM imbalance.m05_lessons WHERE source_run_id=rid AND ordinal=i) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
  SELECT count(*),coalesce(sum(reserved_bytes),0) INTO cnt,total FROM imbalance.m05_retrievals WHERE run_id=rid;
  IF cnt>=4 OR total+budget>cap THEN RAISE EXCEPTION 'BUDGET_EXHAUSTED' USING ERRCODE='P0001'; END IF;
  -- Scope and applicability first. Coarse lexical/tag relevance selects a
  -- bounded candidate window; the trusted host ranks within it locally.
  WITH eligible AS (
   SELECT m.id,'memory' AS typ,imbalance.m05_memory_item(m) AS item
   FROM (SELECT DISTINCT ON(employment_id,key) * FROM imbalance.m05_memory
    WHERE organization_id=r.organization_id AND (employment_id IS NULL OR employment_id=r.employment_id)
    ORDER BY employment_id,key,revision DESC) m WHERE imbalance.m05_memory_current(m)
   UNION ALL
   SELECT l.id,'lesson',imbalance.m05_lesson_item(l) FROM imbalance.m05_lessons l
   WHERE l.id=ANY(pin.lesson_ids) AND l.organization_id=r.organization_id AND l.employment_id=r.employment_id AND imbalance.m05_lesson_current(l)
   AND (b->'tags'||jsonb_build_array(b->>'context')) @> (l.content->'applicability')
   UNION ALL
   SELECT t.id,'transfer',imbalance.m05_transfer_item(t) FROM imbalance.m05_snapshots s JOIN imbalance.m03_execution_pins ep ON ep.id=r.pin_id AND ep.agent_id=s.agent_id
   JOIN imbalance.m05_transfers t ON t.id=ANY(s.transfer_ids) AND t.agent_id=s.agent_id
   WHERE s.id=pin.snapshot_id AND imbalance.m05_transfer_current(t) AND t.content->>'context' IN('general',b->>'context')
  ), scored AS (
   SELECT *,CASE WHEN item->'tags' ?| ARRAY(SELECT jsonb_array_elements_text(b->'tags')) THEN 0 ELSE 1 END AS tag_rank,
    CASE WHEN strpos(lower(item->>'text'),lower(b->>'query'))>0 THEN 0 ELSE 1 END AS phrase_rank,
    CASE WHEN item->>'kind'='commitment' THEN 0 ELSE 1 END AS commitment_rank FROM eligible
  ), lanes AS (
   SELECT *,row_number() OVER(PARTITION BY typ ORDER BY tag_rank,phrase_rank,commitment_rank,id) AS lane_pos FROM scored
  ), ranked AS (
   -- All applicable portable records (snapshot cap 64), plus at most 64
   -- applicable local lessons, get a protected candidate lane. This leaves
   -- at least 128 slots for memory and other scored candidates. The host
   -- still ranks relevance, applicability and commitments, and enforces the
   -- original result and byte budgets. No privilege or token grant changes.
   SELECT *,row_number() OVER(ORDER BY CASE WHEN typ='transfer' OR (typ='lesson' AND lane_pos<=64) THEN 0 ELSE 1 END,
    tag_rank,phrase_rank,commitment_rank,typ,id) AS pos FROM lanes ORDER BY pos LIMIT 257
  )
  SELECT coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='memory' AND pos<=256),'{}'::uuid[]),
   coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='lesson' AND pos<=256),'{}'::uuid[]),
   coalesce(array_agg(id ORDER BY id) FILTER(WHERE typ='transfer' AND pos<=256),'{}'::uuid[]),count(*)>256
  INTO memory_ids,lesson_ids,transfer_ids,truncated FROM ranked;
  PERFORM imbalance.m03_charge_storage(r,octet_length(b::text)+64+16*(cardinality(memory_ids)+cardinality(lesson_ids)+cardinality(transfer_ids)));
  INSERT INTO imbalance.m05_retrievals VALUES(rid,i,b,budget,memory_ids,lesson_ids,transfer_ids,truncated) RETURNING * INTO x;
 END IF;
 SELECT coalesce(jsonb_agg(item ORDER BY id),'[]'::jsonb) INTO result FROM (
 SELECT m.id,imbalance.m05_memory_item(m) item FROM imbalance.m05_memory m WHERE m.id=ANY(x.memory_ids)
 UNION ALL SELECT l.id,imbalance.m05_lesson_item(l) FROM imbalance.m05_lessons l WHERE l.id=ANY(x.lesson_ids)
 UNION ALL SELECT t.id,imbalance.m05_transfer_item(t) FROM imbalance.m05_transfers t WHERE t.id=ANY(x.transfer_ids)
 ) q;
 IF NOT imbalance.m05_receipt_current(r,x) THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.m03_locked_run(rid,f,true);
 RETURN jsonb_build_object('snapshotId',pin.snapshot_id,'items',result,'truncated',x.truncated);
END $$;
