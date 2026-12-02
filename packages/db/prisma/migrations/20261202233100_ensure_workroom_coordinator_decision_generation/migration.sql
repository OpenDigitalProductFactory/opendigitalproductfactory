-- BI-2894D193: forward-only repair if the coordinator generation column is
-- absent. An intact install skips ALTER entirely. This does not change the
-- lock policy of the preceding migration or overwrite an existing generation.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $ensure_coordinator_generation$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute
    WHERE attrelid = '"WorkCapsule"'::regclass
      AND attname = 'coordinatorDecisionGeneration'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "WorkCapsule"
      ADD COLUMN IF NOT EXISTS "coordinatorDecisionGeneration" INTEGER NOT NULL DEFAULT 0;
  END IF;
END;
$ensure_coordinator_generation$;
COMMIT;
