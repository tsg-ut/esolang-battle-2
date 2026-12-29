-- AlterTable
ALTER TABLE "Submission" ADD COLUMN     "teamId" INTEGER;

-- 今の盤面と順位表は、今の所属で計算している。同じ結果になるように、今の所属で埋める。
-- 同じコンテストの 2 つ以上のチームに入っている人の提出は、どのチームか決まらないため埋めない
UPDATE "Submission" AS s
SET "teamId" = m."teamId"
FROM "Problem" AS p, (
  SELECT tu."B" AS "userId", t."contestId", min(t."id") AS "teamId"
  FROM "_TeamToUser" AS tu
  JOIN "Team" AS t ON t."id" = tu."A"
  GROUP BY tu."B", t."contestId"
  HAVING count(*) = 1
) AS m
WHERE p."id" = s."problemId" AND m."contestId" = p."contestId" AND m."userId" = s."userId";

-- CreateIndex
CREATE INDEX "Submission_teamId_idx" ON "Submission"("teamId");

-- AddForeignKey
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 前の版は teamId を書かない。デプロイの途中や、前の版に戻している間の提出にも、
-- 受け付けたときのチームを記録する。前の版に戻す必要がなくなったら消す
CREATE FUNCTION "set_submission_team"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT min(t."id") INTO NEW."teamId"
  FROM "Problem" AS p
  JOIN "Team" AS t ON t."contestId" = p."contestId"
  JOIN "_TeamToUser" AS tu ON tu."A" = t."id" AND tu."B" = NEW."userId"
  WHERE p."id" = NEW."problemId"
  HAVING count(*) = 1;
  RETURN NEW;
END
$$;

CREATE TRIGGER "Submission_set_team" BEFORE INSERT ON "Submission"
FOR EACH ROW WHEN (NEW."teamId" IS NULL) EXECUTE FUNCTION "set_submission_team"();
