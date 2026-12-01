-- @migration-safety: data-safe: nullable metadata, scoped projection, no new table.
CREATE TYPE "WorkroomHoldKind" AS ENUM ('person', 'system', 'decision', 'runtime', 'source');
ALTER TABLE "WorkCapsuleRelation"
  ADD COLUMN "holdKind" "WorkroomHoldKind",
  ADD COLUMN "resolverRef" TEXT,
  ADD COLUMN "wakeCondition" TEXT;

INSERT INTO "graph_relation_type" ("key", "relation_class", "label", "inverse_label", "status") VALUES
  ('WORKROOM_DEPENDS_ON', 'semantic', 'workroom depends on', 'is a prerequisite of', 'active'),
  ('WORKROOM_BLOCKS', 'semantic', 'workroom blocks', 'is blocked by', 'active'),
  ('WORKROOM_CONTRIBUTES_TO', 'semantic', 'workroom contributes to', 'receives contribution from', 'active')
ON CONFLICT ("key") DO NOTHING;

-- The source row owns the facts. The graph holds only the edge identity, not
-- resolver, wake or evidence content. The trigger also handles deletes caused
-- by cascading removal of either Workroom without needing its row to exist.
CREATE INDEX "graph_edge_workroom_relation_idx" ON "graph_edge" ((props->>'workroomRelationId'))
  WHERE rel_type IN ('WORKROOM_DEPENDS_ON', 'WORKROOM_BLOCKS', 'WORKROOM_CONTRIBUTES_TO');

CREATE FUNCTION project_workroom_graph_relation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  relation_key text;
  from_key text;
  to_key text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD."relation" IN ('depends-on', 'blocks', 'contributes-to') THEN
      DELETE FROM "graph_edge"
      WHERE rel_type IN ('WORKROOM_DEPENDS_ON', 'WORKROOM_BLOCKS', 'WORKROOM_CONTRIBUTES_TO')
        AND props->>'workroomRelationId' = OLD."id";
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  END IF;

  relation_key := CASE NEW."relation"
    WHEN 'depends-on' THEN 'WORKROOM_DEPENDS_ON'
    WHEN 'blocks' THEN 'WORKROOM_BLOCKS'
    WHEN 'contributes-to' THEN 'WORKROOM_CONTRIBUTES_TO'
  END;
  IF relation_key IS NULL THEN RETURN NEW; END IF;

  SELECT "capsuleId" INTO STRICT from_key FROM "WorkCapsule" WHERE "id" = NEW."fromWorkroomId";
  SELECT "capsuleId" INTO STRICT to_key FROM "WorkCapsule" WHERE "id" = NEW."toWorkroomId";
  INSERT INTO "graph_node" (key, labels, props)
    SELECT k, ARRAY['Workroom'], '{"scope":"install","organizationId":null}'::jsonb
    FROM unnest(ARRAY[from_key, to_key]) AS keys(k) ORDER BY k
    ON CONFLICT (key) DO NOTHING;

  IF NOT EXISTS (SELECT 1 FROM "graph_node" WHERE key = from_key AND 'Workroom' = ANY(labels))
     OR NOT EXISTS (SELECT 1 FROM "graph_node" WHERE key = to_key AND 'Workroom' = ANY(labels)) THEN
    RAISE EXCEPTION 'Workroom key conflicts with a different graph node kind';
  END IF;

  INSERT INTO "graph_edge" (src_key, dst_key, rel_type, props)
    VALUES (from_key, to_key, relation_key, jsonb_build_object('workroomRelationId', NEW."id"))
    ON CONFLICT (src_key, dst_key, rel_type) DO UPDATE SET props = excluded.props;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "WorkCapsuleRelation_project_graph"
  AFTER INSERT OR UPDATE OR DELETE ON "WorkCapsuleRelation"
  FOR EACH ROW EXECUTE FUNCTION project_workroom_graph_relation();

-- Legacy rows, if any, can be mirrored without inventing their hold metadata.
UPDATE "WorkCapsuleRelation" SET "relation" = "relation"
WHERE "relation" IN ('depends-on', 'blocks', 'contributes-to');
