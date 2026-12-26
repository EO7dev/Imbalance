SET LOCAL search_path TO pg_catalog,imbalance;
-- Worker-only verified build intake. The trusted worker must have independently
-- validated repository permission, build isolation/cleanup and every file digest.
-- The API cannot forge a ready artifact; no actual provider credentials in DB.
CREATE FUNCTION imbalance.m03_begin_build(p_build uuid,p_fence uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE b imbalance.m03_artifact_builds%ROWTYPE;
BEGIN
 IF p_fence IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT * INTO b FROM imbalance.m03_artifact_builds WHERE id=p_build FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 IF b.status='building' AND b.build_fence=p_fence THEN RETURN false; END IF;
 IF b.status<>'blocked' OR NOT EXISTS(SELECT 1 FROM imbalance.m03_repository_grants g WHERE g.creator_id=b.creator_id AND g.repository_id=b.repository_id AND g.repository=b.repository AND g.revoked_at IS NULL AND g.verified_at<=clock_timestamp() AND g.expires_at>clock_timestamp()) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m03_artifact_builds SET status='building',reason=NULL,build_fence=p_fence WHERE id=p_build;
 RETURN true;
END $$;
CREATE FUNCTION imbalance.m03_finish_build(p_build uuid,p_fence uuid,p_digest text,p_manifest jsonb,p_files jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE b imbalance.m03_artifact_builds%ROWTYPE; item jsonb; expected jsonb; bytes bytea; total bigint:=0; artifact uuid; index_num integer:=0; canonical jsonb; file_tuples jsonb;
BEGIN
 SELECT * INTO b FROM imbalance.m03_artifact_builds WHERE id=p_build FOR UPDATE;
 IF NOT FOUND OR b.status<>'building' OR b.build_fence IS DISTINCT FROM p_fence OR p_fence IS NULL THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM imbalance.m03_repository_grants g WHERE g.creator_id=b.creator_id AND g.repository_id=b.repository_id AND g.repository=b.repository AND g.revoked_at IS NULL AND g.verified_at<=clock_timestamp() AND g.expires_at>clock_timestamp()) THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 IF p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_manifest IS NULL OR jsonb_typeof(p_manifest)<>'object' OR octet_length(p_manifest::text)>1048576
 OR p_files IS NULL OR jsonb_typeof(p_files)<>'array' OR octet_length(p_files::text)>45000000
 OR p_manifest->>'runtime' IS DISTINCT FROM 'node24' OR p_manifest->>'sdkRevision' IS DISTINCT FROM '1'
 OR p_manifest->>'entrypoint' IS DISTINCT FROM b.entrypoint OR p_manifest->'source'->>'repository' IS DISTINCT FROM b.repository
 OR p_manifest->'source'->>'repositoryId' IS DISTINCT FROM b.repository_id::text OR p_manifest->'source'->>'commit' IS DISTINCT FROM b.source_commit
 OR jsonb_typeof(p_manifest->'files') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 IF jsonb_array_length(p_files) NOT BETWEEN 2 AND 4096 OR jsonb_array_length(p_manifest->'files')<>jsonb_array_length(p_files) THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 SELECT jsonb_agg(jsonb_build_array(x->'path',x->'size',x->'sha256') ORDER BY n) INTO file_tuples
 FROM jsonb_array_elements(p_manifest->'files') WITH ORDINALITY AS f(x,n);
 canonical:=jsonb_build_array('imbalance-artifact-v1',p_manifest->'source'->'repositoryId',p_manifest->'source'->'repository',p_manifest->'source'->'commit',p_manifest->'source'->'tree',
 p_manifest->'lockfileDigest',p_manifest->'runtime',p_manifest->'sdkRevision',p_manifest->'checkpointFormat',p_manifest->'entrypoint',p_manifest->'buildImageDigest',file_tuples);
 -- All canonical manifest strings are restricted ASCII tokens / relative paths by
 -- the trusted artifact validator. JSONB array layout differs only by comma spaces.
 IF encode(sha256(convert_to(replace(canonical::text,', ',','),'UTF8')),'hex')<>p_digest THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 
 FOR item IN SELECT x FROM jsonb_array_elements(p_files) x LOOP
  expected:=p_manifest->'files'->index_num; index_num:=index_num+1;
  IF jsonb_typeof(item)<>'object' OR item-ARRAY['path','contentsBase64']<>'{}'::jsonb OR NOT item ?& ARRAY['path','contentsBase64']
   OR item->>'path' IS DISTINCT FROM expected->>'path' OR jsonb_typeof(item->'contentsBase64')<>'string' OR length(item->>'contentsBase64')>2796204
  THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  BEGIN bytes:=decode(item->>'contentsBase64','base64'); EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END;
  IF octet_length(bytes)>2097152 OR octet_length(bytes)::text IS DISTINCT FROM expected->>'size' OR encode(sha256(bytes),'hex') IS DISTINCT FROM expected->>'sha256'
  THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
  total:=total+octet_length(bytes); IF total>33554432 THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 END LOOP;
 INSERT INTO imbalance.m03_artifacts(build_id,agent_id,creator_id,digest,manifest,files) VALUES(b.id,b.agent_id,b.creator_id,p_digest,p_manifest,p_files) RETURNING id INTO artifact;
 UPDATE imbalance.m03_artifact_builds SET status='ready',artifact_id=artifact,build_fence=NULL WHERE id=b.id;
 RETURN artifact;
END $$;
CREATE FUNCTION imbalance.m03_fail_build(p_build uuid,p_fence uuid,p_unknown boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 IF p_unknown IS NULL OR p_fence IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE='P0001'; END IF;
 UPDATE imbalance.m03_artifact_builds SET status=CASE WHEN p_unknown THEN 'reconciliation_required' ELSE 'failed' END,
 reason=CASE WHEN p_unknown THEN 'outcome_unknown' ELSE 'build_failed' END,build_fence=NULL WHERE id=p_build AND status='building' AND build_fence=p_fence;
 RETURN FOUND;
END $$;
CREATE FUNCTION imbalance.m03_worker_artifact(p_run uuid,p_fence uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE r imbalance.m03_runs%ROWTYPE; payload jsonb;
BEGIN
 r:=imbalance.m03_locked_run(p_run,p_fence,true);
 SELECT jsonb_build_object('registration',jsonb_build_object('manifest',a.manifest,'artifactDigest',a.digest),'files',a.files)
 INTO payload FROM imbalance.m03_execution_pins p JOIN imbalance.m03_artifacts a ON a.id=p.artifact_id AND a.digest=p.artifact_digest AND a.agent_id=p.agent_id
 WHERE p.id=r.pin_id AND p.organization_id=r.organization_id AND p.employment_id=r.employment_id AND a.digest=r.artifact_digest;
 IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 RETURN payload;
END $$;
REVOKE ALL ON FUNCTION imbalance.m03_begin_build(uuid,uuid),imbalance.m03_finish_build(uuid,uuid,text,jsonb,jsonb),imbalance.m03_fail_build(uuid,uuid,boolean),imbalance.m03_worker_artifact(uuid,uuid) FROM PUBLIC,imbalance_app;
GRANT EXECUTE ON FUNCTION imbalance.m03_begin_build(uuid,uuid),imbalance.m03_finish_build(uuid,uuid,text,jsonb,jsonb),imbalance.m03_fail_build(uuid,uuid,boolean),imbalance.m03_worker_artifact(uuid,uuid) TO imbalance_worker;
