-- CreateTable
CREATE TABLE "TeamMember" (
    "teamId" INTEGER NOT NULL,
    "contestId" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "isAdmin" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamMember_pkey" PRIMARY KEY ("contestId","userId")
);

-- CreateIndex
CREATE INDEX "TeamMember_userId_idx" ON "TeamMember"("userId");

-- CreateIndex
CREATE INDEX "TeamMember_teamId_idx" ON "TeamMember"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX "Team_id_contestId_key" ON "Team"("id", "contestId");

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_contestId_fkey" FOREIGN KEY ("teamId", "contestId") REFERENCES "Team"("id", "contestId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 写している間に、動いている前の版が所属を変えて、漏れることを防ぐ
LOCK TABLE "_TeamToUser" IN SHARE ROW EXCLUSIVE MODE;

-- 同じコンテストの 2 つのチームに入っている人がいると、主キーの重複で失敗し、デプロイが止まる
INSERT INTO "TeamMember" ("teamId", "contestId", "userId")
SELECT t."id", t."contestId", tu."B"
FROM "_TeamToUser" AS tu
JOIN "Team" AS t ON t."id" = tu."A";

-- 前の版は _TeamToUser だけを読み書きする。デプロイの途中や、前の版に戻している間も
-- 同じ所属になるように、片方の変更をもう片方に写す。前の版に戻す必要がなくなったら消す
CREATE FUNCTION "copy_member_from_legacy"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "TeamMember" WHERE "teamId" = OLD."A" AND "userId" = OLD."B";
  ELSE
    INSERT INTO "TeamMember" ("teamId", "contestId", "userId")
    SELECT t."id", t."contestId", NEW."B"
    FROM "Team" AS t
    WHERE t."id" = NEW."A"
    -- 前の版の画面でも 2 つ目のチームには入れないため、失敗させずに無視する
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "_TeamToUser_copy" AFTER INSERT OR DELETE ON "_TeamToUser"
FOR EACH ROW EXECUTE FUNCTION "copy_member_from_legacy"();

CREATE FUNCTION "copy_member_to_legacy"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "_TeamToUser" WHERE "A" = OLD."teamId" AND "B" = OLD."userId";
  ELSE
    INSERT INTO "_TeamToUser" ("A", "B") VALUES (NEW."teamId", NEW."userId") ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "TeamMember_copy" AFTER INSERT OR DELETE ON "TeamMember"
FOR EACH ROW EXECUTE FUNCTION "copy_member_to_legacy"();
