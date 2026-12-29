-- CreateEnum
CREATE TYPE "ContestRole" AS ENUM ('ADMIN', 'TESTER');

-- AlterTable
ALTER TABLE "AdminLog" ADD COLUMN     "contestId" INTEGER;

-- CreateTable
CREATE TABLE "ContestStaff" (
    "contestId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "ContestRole" NOT NULL,
    "grantedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ContestStaff_pkey" PRIMARY KEY ("contestId","userId")
);

-- CreateIndex
CREATE INDEX "ContestStaff_userId_idx" ON "ContestStaff"("userId");

-- CreateIndex
CREATE INDEX "AdminLog_contestId_idx" ON "AdminLog"("contestId");

-- AddForeignKey
ALTER TABLE "ContestStaff" ADD CONSTRAINT "ContestStaff_contestId_fkey" FOREIGN KEY ("contestId") REFERENCES "Contest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContestStaff" ADD CONSTRAINT "ContestStaff_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContestStaff" ADD CONSTRAINT "ContestStaff_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
