-- @migration-safety: data-safe: Add a defaulted flag and derive it only from existing defect evidence. No status or ownership changes.
ALTER TABLE "BacklogItem" ADD COLUMN "defectTracked" BOOLEAN NOT NULL DEFAULT false;

CREATE FUNCTION dpf_has_break_fix_shape(claims jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(
      CASE jsonb_typeof(claims)
        WHEN 'array' THEN claims
        WHEN 'object' THEN jsonb_build_array(claims)
        ELSE '[]'::jsonb
      END
    ) AS entry(value)
    WHERE btrim(entry.value->>'workShape') ~ '^delivery-break-fix@[0-9]+\.[0-9]+\.[0-9]+$'
       OR (entry.value->>'workShapeKey' = 'delivery-break-fix'
           AND entry.value->>'workShapeVersion' ~ '^[0-9]+\.[0-9]+\.[0-9]+$')
  );
$$;

-- Latch the classification before subsequent edits can remove its evidence.
CREATE FUNCTION dpf_backlog_preserve_defect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW."defectTracked" := NEW."defectTracked" OR OLD."defectTracked";
  END IF;
  NEW."defectTracked" := NEW."defectTracked"
    OR COALESCE(NEW."workType" = 'bug' OR NEW."source" = 'functional-test-failure', false)
    OR EXISTS (SELECT 1 FROM "FeatureBuild" b WHERE b."id" = NEW."activeBuildId" AND b."kind"::text = 'fix');
  RETURN NEW;
END;
$$;

CREATE TRIGGER "BacklogItem_preserve_defect"
BEFORE INSERT OR UPDATE OF "defectTracked", "workType", "source", "activeBuildId" ON "BacklogItem"
FOR EACH ROW EXECUTE FUNCTION dpf_backlog_preserve_defect();

CREATE FUNCTION dpf_break_fix_activity_latches_defect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "BacklogItem" SET "defectTracked" = true
  WHERE "id" = NEW."backlogItemId" AND NOT "defectTracked";
  RETURN NULL;
END;
$$;

CREATE TRIGGER "BacklogItemActivity_latch_defect"
AFTER INSERT ON "BacklogItemActivity"
FOR EACH ROW WHEN (NEW."kind" = 'break_fix_declared')
EXECUTE FUNCTION dpf_break_fix_activity_latches_defect();

CREATE FUNCTION dpf_room_latches_defect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."backlogItemId" IS NOT NULL AND (dpf_has_break_fix_shape(NEW."scopeClaims")
    OR EXISTS (SELECT 1 FROM "FeatureBuild" b WHERE b."id" = NEW."featureBuildId" AND b."kind"::text = 'fix')) THEN
    UPDATE "BacklogItem" SET "defectTracked" = true
    WHERE ("id" = NEW."backlogItemId" OR "itemId" = NEW."backlogItemId") AND NOT "defectTracked";
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER "WorkCapsule_latch_defect"
AFTER INSERT OR UPDATE OF "scopeClaims", "backlogItemId", "featureBuildId" ON "WorkCapsule"
FOR EACH ROW EXECUTE FUNCTION dpf_room_latches_defect();

CREATE FUNCTION dpf_fix_build_latches_defect() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "BacklogItem" i SET "defectTracked" = true
  WHERE NOT i."defectTracked" AND (i."activeBuildId" = NEW."id" OR EXISTS (
    SELECT 1 FROM "WorkCapsule" w WHERE w."featureBuildId" = NEW."id"
      AND w."backlogItemId" IN (i."id", i."itemId")
  ));
  RETURN NULL;
END;
$$;

CREATE TRIGGER "FeatureBuild_latch_defect"
AFTER UPDATE OF "kind" ON "FeatureBuild"
FOR EACH ROW WHEN (NEW."kind"::text = 'fix') EXECUTE FUNCTION dpf_fix_build_latches_defect();

-- Backfill attributable history without reopening or rewriting any item.
UPDATE "BacklogItem" i SET "defectTracked" = true
WHERE i."workType" = 'bug' OR i."source" = 'functional-test-failure'
  OR EXISTS (SELECT 1 FROM "FeatureBuild" b WHERE b."id" = i."activeBuildId" AND b."kind"::text = 'fix')
  OR EXISTS (SELECT 1 FROM "BacklogItemActivity" a WHERE a."backlogItemId" = i."id" AND a."kind" = 'break_fix_declared')
  OR EXISTS (
    SELECT 1 FROM "WorkCapsule" w LEFT JOIN "FeatureBuild" b ON b."id" = w."featureBuildId"
    WHERE w."backlogItemId" IN (i."id", i."itemId")
      AND (dpf_has_break_fix_shape(w."scopeClaims") OR b."kind"::text = 'fix')
  );
