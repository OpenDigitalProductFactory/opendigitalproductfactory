-- BI-DDA6E7A3: per-run outcome record for platform jobs on any engine.
CREATE TYPE "JobFunctionRunOutcome" AS ENUM ('completed', 'skipped', 'failed');

CREATE TABLE "JobFunctionRun" (
  "id" TEXT NOT NULL,
  "functionKey" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "scheduledAt" TIMESTAMP(3) NOT NULL,
  "finishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "outcome" "JobFunctionRunOutcome" NOT NULL,
  "detail" TEXT,
  "attempt" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "JobFunctionRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "JobFunctionRun_functionKey_eventId_key" ON "JobFunctionRun"("functionKey", "eventId");
CREATE INDEX "JobFunctionRun_functionKey_scheduledAt_idx" ON "JobFunctionRun"("functionKey", "scheduledAt");
CREATE INDEX "JobFunctionRun_finishedAt_idx" ON "JobFunctionRun"("finishedAt");
