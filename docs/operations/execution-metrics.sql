-- 指定した期間の提出とコードテストの、回数、待ち時間、実行時間 (秒)
-- 使い方: docs/operations/execution-metrics.md
WITH ranked AS (
  SELECT
    m.*,
    ROW_NUMBER() OVER (PARTITION BY kind, COALESCE("submissionId", -id) ORDER BY id) AS n
  FROM "ExecutionMetric" m
  WHERE NOT failed
),
target AS (
  -- 再判定を除くため、提出ごとに最初の成功だけを使う
  SELECT
    kind,
    "timedOut",
    COALESCE(l.name, '(削除済み)') AS language,
    EXTRACT(EPOCH FROM "startedAt" - "queuedAt") AS wait,
    EXTRACT(EPOCH FROM "finishedAt" - "startedAt") AS run,
    EXTRACT(EPOCH FROM "finishedAt" - "queuedAt") AS total
  FROM ranked
  LEFT JOIN "Language" l ON l.id = ranked."languageId"
  WHERE n = 1
    AND "queuedAt" >= (:'from'::timestamptz AT TIME ZONE 'UTC')
    AND "queuedAt" < (:'to'::timestamptz AT TIME ZONE 'UTC')
)
SELECT
  kind AS "種類",
  COALESCE(language, '全体') AS "言語",
  COUNT(*) AS "回数",
  COUNT(*) FILTER (WHERE "timedOut") AS "時間切れ",
  ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY wait)::numeric, 1) AS "待ち 50%",
  ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY wait)::numeric, 1) AS "待ち 95%",
  ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY run)::numeric, 1) AS "実行 50%",
  ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY run)::numeric, 1) AS "実行 95%",
  -- 性能の目標に合わせて、時間切れを除く
  ROUND((PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY total)
    FILTER (WHERE NOT "timedOut"))::numeric, 1) AS "結果まで 95%"
FROM target
GROUP BY GROUPING SETS ((kind), (kind, language))
ORDER BY kind, GROUPING(language) DESC, COUNT(*) DESC;
