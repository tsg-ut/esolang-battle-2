-- CreateEnum
CREATE TYPE "ExecutionKind" AS ENUM ('SUBMISSION', 'TEST');

-- CreateTable
CREATE TABLE "ExecutionMetric" (
    "id" SERIAL NOT NULL,
    "kind" "ExecutionKind" NOT NULL,
    "queuedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL,
    "timedOut" BOOLEAN NOT NULL,
    "failed" BOOLEAN NOT NULL,
    "submissionId" INTEGER,
    "languageId" INTEGER,

    CONSTRAINT "ExecutionMetric_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExecutionMetric_queuedAt_idx" ON "ExecutionMetric"("queuedAt");

-- CreateIndex
CREATE INDEX "ExecutionMetric_submissionId_idx" ON "ExecutionMetric"("submissionId");

-- AddForeignKey
ALTER TABLE "ExecutionMetric" ADD CONSTRAINT "ExecutionMetric_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExecutionMetric" ADD CONSTRAINT "ExecutionMetric_languageId_fkey" FOREIGN KEY ("languageId") REFERENCES "Language"("id") ON DELETE SET NULL ON UPDATE CASCADE;
