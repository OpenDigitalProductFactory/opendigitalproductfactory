-- BI-2894D193: zero is the pre-fence generation, not a grant to launch or act.
ALTER TABLE "WorkCapsule" ADD COLUMN "coordinatorDecisionGeneration" INTEGER NOT NULL DEFAULT 0;
