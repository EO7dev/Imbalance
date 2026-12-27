CREATE TABLE imbalance.p05_offers(
 invite_id uuid PRIMARY KEY REFERENCES imbalance.hiring_invites(id),
 agent_id uuid NOT NULL, revision integer NOT NULL, certificate_id uuid NOT NULL REFERENCES imbalance.m06_certificates(id),
 FOREIGN KEY(agent_id,revision) REFERENCES imbalance.m08_listing_revisions(agent_id,revision)
);
ALTER TABLE imbalance.p05_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON imbalance.p05_offers FROM PUBLIC,imbalance_app,imbalance_worker,imbalance_evaluator;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON imbalance.p05_offers FOR EACH ROW EXECUTE FUNCTION imbalance.m02_no_revision_changes();

CREATE FUNCTION imbalance.p05_validate(g uuid,rev integer,h text,cert uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE x imbalance.m08_listing_revisions; ev imbalance.m06_evaluations; creator uuid;
BEGIN
 SELECT creator_id INTO STRICT creator FROM imbalance.agents WHERE id=g;
 PERFORM pg_advisory_xact_lock(808015,hashtext(creator::text));
 SELECT * INTO x FROM imbalance.m08_listing_revisions WHERE agent_id=g ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND OR x.revision IS DISTINCT FROM rev OR x.binding_digest IS DISTINCT FROM h THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 IF x.status<>'draft' THEN RAISE EXCEPTION 'INVALID_TRANSITION' USING ERRCODE='P0001'; END IF;
 SELECT * INTO STRICT ev FROM imbalance.m06_evaluations WHERE id=x.evaluation_id;
 IF NOT EXISTS(SELECT 1 FROM imbalance.m06_certificates c WHERE c.id=cert AND c.evaluation_id=x.evaluation_id
 AND c.agent_id=g AND c.binding_digest=h AND c.expires_at>clock_timestamp()
 AND NOT EXISTS(SELECT 1 FROM imbalance.m06_certificate_revocations WHERE certificate_id=c.id))
 OR imbalance.m05_digest(imbalance.m06_binding(g,ev.request_args->'candidate')) IS DISTINCT FROM h
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
END $$;

CREATE FUNCTION imbalance.p05_offer(g uuid,k uuid,rev integer,h text,cert uuid,code_hash text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE a uuid:=imbalance.actor_id(); offer uuid; prior uuid;
BEGIN
 PERFORM imbalance.m05_creator(g);
 PERFORM pg_advisory_xact_lock(808015,hashtext(a::text));
 SELECT id INTO prior FROM imbalance.hiring_invites WHERE creator_id=a AND request_id=k;
 IF prior IS NOT NULL AND NOT EXISTS(SELECT 1 FROM imbalance.p05_offers WHERE invite_id=prior AND agent_id=g AND certificate_id=cert AND revision=rev)
 THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.p05_validate(g,rev,h,cert);
 offer:=imbalance.offer_employment_with_consent(g,code_hash,k);
 IF prior IS NULL THEN
  INSERT INTO imbalance.p05_offers VALUES(offer,g,rev,cert);
 END IF;
 RETURN offer;
END $$;

CREATE FUNCTION imbalance.p05_review(o uuid,i uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE result jsonb;
BEGIN
 PERFORM imbalance.require_owner(o);
 IF NOT EXISTS(SELECT 1 FROM imbalance.hiring_invites WHERE id=i AND organization_id=o) THEN RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE='P0001'; END IF;
 SELECT jsonb_build_object('inviteId',i,'agentId',l.agent_id,'certificateId',a.certificate_id,'bindingDigest',l.binding_digest,
 'expectedRevision',l.revision,'terms',l.terms,'termsDigest',imbalance.m05_digest(l.terms),'expiresAt',imbalance.m05_time(c.expires_at))
 INTO result FROM imbalance.p05_offers a JOIN imbalance.m08_listing_revisions l ON l.agent_id=a.agent_id AND l.revision=a.revision
 JOIN imbalance.m06_certificates c ON c.id=a.certificate_id WHERE a.invite_id=i;
 RETURN result;
END $$;

ALTER FUNCTION imbalance.accept_invite(uuid,uuid) RENAME TO p05_commit_invite;
REVOKE ALL ON FUNCTION imbalance.p05_commit_invite(uuid,uuid) FROM PUBLIC,imbalance_app;
CREATE FUNCTION imbalance.accept_invite(p_invite uuid,p_org uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
BEGIN
 PERFORM imbalance.require_owner(p_org);
 PERFORM 1 FROM imbalance.organizations WHERE id=p_org FOR UPDATE;
 IF EXISTS(SELECT 1 FROM imbalance.p05_offers a JOIN imbalance.hiring_invites i ON i.id=a.invite_id WHERE a.invite_id=p_invite AND i.organization_id=p_org)
 THEN RAISE EXCEPTION 'UNAVAILABLE' USING ERRCODE='P0001'; END IF;
 RETURN imbalance.p05_commit_invite(p_invite,p_org);
END $$;
CREATE FUNCTION imbalance.p05_accept(o uuid,i uuid,expected jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,imbalance AS $$
DECLARE review jsonb:=imbalance.p05_review(o,i);
BEGIN
 IF review IS NULL OR review IS DISTINCT FROM expected THEN RAISE EXCEPTION 'STALE_REVISION' USING ERRCODE='P0001'; END IF;
 PERFORM imbalance.p05_validate((review->>'agentId')::uuid,(review->>'expectedRevision')::integer,review->>'bindingDigest',(review->>'certificateId')::uuid);
 RETURN imbalance.p05_commit_invite(i,o);
END $$;

ALTER FUNCTION imbalance.m03_pin_current(uuid) RENAME TO p05_base_pin;
CREATE FUNCTION imbalance.m03_pin_current(p_pin uuid) RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,imbalance AS $$
DECLARE p imbalance.m03_execution_pins; a imbalance.p05_offers; l imbalance.m08_listing_revisions; k text;
BEGIN
 IF NOT coalesce(imbalance.p05_base_pin(p_pin),false) THEN RETURN false; END IF;
 SELECT * INTO STRICT p FROM imbalance.m03_execution_pins WHERE id=p_pin;
 SELECT x.* INTO a FROM imbalance.p05_offers x JOIN imbalance.employments e ON e.invite_id=x.invite_id WHERE e.id=p.employment_id;
 IF NOT FOUND THEN RETURN true; END IF;
 SELECT * INTO STRICT l FROM imbalance.m08_listing_revisions WHERE agent_id=a.agent_id AND revision=a.revision;
 FOREACH k IN ARRAY ARRAY['maxTokens','maxCostMicros','maxSeconds','maxToolCalls'] LOOP
  IF (p.budgets->>k)::bigint>(l.terms->'limits'->>k)::bigint THEN RETURN false; END IF;
 END LOOP;
 RETURN (l.terms->'capabilities') @> p.grants AND EXISTS(
 SELECT 1 FROM imbalance.m06_certificates c JOIN imbalance.m06_releases r ON r.agent_id=c.agent_id AND r.binding_digest=c.binding_digest
 WHERE c.id=a.certificate_id AND c.agent_id=p.agent_id AND c.binding_digest=l.binding_digest AND c.expires_at>clock_timestamp()
 AND NOT EXISTS(SELECT 1 FROM imbalance.m06_certificate_revocations WHERE certificate_id=c.id)
 AND r.version_id=p.version_id AND r.artifact_id=p.artifact_id AND r.credential_revision=p.credential_revision AND r.snapshot_id IS NULL);
END $$;
REVOKE ALL ON FUNCTION imbalance.m03_pin_current(uuid),imbalance.accept_invite(uuid,uuid),imbalance.p05_validate(uuid,integer,text,uuid),imbalance.p05_offer(uuid,uuid,integer,text,uuid,text),imbalance.p05_review(uuid,uuid),imbalance.p05_accept(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION imbalance.accept_invite(uuid,uuid),imbalance.p05_offer(uuid,uuid,integer,text,uuid,text),imbalance.p05_review(uuid,uuid),imbalance.p05_accept(uuid,uuid,jsonb) TO imbalance_app;
