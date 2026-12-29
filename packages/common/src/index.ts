import { z } from 'zod';

import { MIN_PASSWORD_LENGTH } from './config';

export const loginSchema = z.object({
  email: z.email(),
  password: z.string(),
});

export const newPasswordSchema = z.string().min(MIN_PASSWORD_LENGTH, {
  message: `パスワードは ${MIN_PASSWORD_LENGTH} 文字以上にしてください`,
});

export const registerSchema = z.object({
  email: z.email(),
  name: z.string().min(1),
  password: newPasswordSchema,
});

export const contestIdSchema = z.object({
  contestId: z.number(),
});

export const problemIdSchema = z.object({
  problemId: z.number(),
});

export const submissionIdSchema = z.object({
  submissionId: z.number(),
});

export const listInContestSchema = z.object({
  contestId: z.number().optional(),
});

export const listProblemsSchema = listInContestSchema;

export const submissionFilterSchema = z.object({
  userId: z.string().optional(),
  userName: z.any().optional(), // StringFilterDropdown からオブジェクトが来ることがある
  teamId: z.number().optional(),
  problemId: z.union([z.number(), z.array(z.number())]).optional(),
  languageId: z.union([z.number(), z.array(z.number())]).optional(),
  contestId: z.number().optional(),
  status: z.union([z.string(), z.array(z.string())]).optional(),
  orderBy: z.enum(['id', 'submittedAt', 'codeLength', 'score']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
});

/**
 * REST API (GET /submissions) 用のフィルタ。
 * クエリパラメータで表せるように、画面用の submissionFilterSchema と違って単一の値だけを受け付ける
 */
export const restSubmissionFilterSchema = submissionFilterSchema.extend({
  userName: z.string().optional(),
  problemId: z.number().optional(),
  languageId: z.number().optional(),
  status: z.string().optional(),
});

export const MAX_CODE_SIZE = 1 * 1024 * 1024; // 1MB

export const AVATAR_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_AVATAR_FILE_SIZE = 2 * 1024 * 1024; // 2MB
export const MAX_AVATAR_DATA_URL_LENGTH = 3 * 1024 * 1024; // Approx 2MB (handles Base64 overhead)

const AVATAR_DATA_URL_PATTERN =
  /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * 先頭のバイト列から画像の形式を判定する。許可していない形式 (AVIF や SVG など) は null を返す
 */
function detectAvatarContentType(base64: string): string | null {
  // base64 の先頭 16 文字 = 12 バイトで、許可している形式はすべて判定できる
  let header: string;
  try {
    header = atob(base64.slice(0, 16));
  } catch {
    return null;
  }
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * アバターとして許可するデータURLを解析する。許可しない形式の場合は null を返す
 *
 * データURLに書かれた形式は利用者の申告なので信用せず、中身から判定した形式を返す
 */
export function parseAvatarDataUrl(value: string): { contentType: string; base64: string } | null {
  const match = value.match(AVATAR_DATA_URL_PATTERN);
  if (!match) return null;
  const contentType = detectAvatarContentType(match[2]);
  return contentType ? { contentType, base64: match[2] } : null;
}

export const contestSummarySchema = z.object({
  id: z.number(),
  name: z.string(),
  startAt: z.string(),
  endAt: z.string(),
  /** false は限定公開 (スタッフとチームのメンバーだけが見られる) */
  isPublic: z.boolean(),
});

export const submissionSummarySchema = z.object({
  id: z.number(),
  codeLength: z.number(),
  submittedAt: z.string(),
  status: z.enum(['AC', 'WA', 'TLE', 'RE', 'WJ', 'IE']),
  score: z.number().nullable(),
  message: z.string().nullable(),
  languageId: z.number(),
  userId: z.string(),
  problemId: z.number(),
  teamId: z.number().nullable(), // 提出したときのチーム
  user: z.object({
    id: z.string(),
    name: z.string().nullable(),
    image: z.string().nullable().optional(),
    isAdmin: z.boolean(),
    teams: z.array(
      z.object({
        id: z.number(),
        name: z.string(),
        color: z.string(),
        contestId: z.number(),
      })
    ),
  }),
  problem: z.object({
    id: z.number(),
    title: z.string(),
    contest: z
      .object({
        id: z.number(),
        name: z.string(),
      })
      .optional(),
  }),
  language: z.object({
    id: z.number(),
    name: z.string(),
  }),
  /** コンテスト時間内の提出か (時間外の提出は盤面・順位表に反映されない) */
  inTime: z.boolean(),
});

export const boardSummarySchema = z.object({
  id: z.number(),
  contestId: z.number(),
  type: z.string(),
  config: z.any(),
  state: z.any(),
  lastUpdated: z.string(),
});

export const testCodeSchema = z.object({
  code: z.string().max(2 * 1024 * 1024), // Approx 2MB
  isBase64: z.boolean().optional(),
  languageId: z.number(),
  stdin: z.string().max(MAX_CODE_SIZE).optional(),
});

export const submitCodeSchema = z.object({
  code: z.string().max(2 * 1024 * 1024), // Approx 2MB (handles 1MB binary + Base64 overhead)
  isBase64: z.boolean().optional(),
  languageId: z.number(),
  problemId: z.number(),
});

export const submittableLanguageSchema = z.object({
  teamId: z.number(),
  contestId: z.number(),
});

export const upsertProblemSchema = z.object({
  id: z.number().nullable(),
  contestId: z.number(),
  title: z.string(),
  problemStatement: z.string(),
  checkerType: z.enum(['BUILTIN', 'CUSTOM']).optional(),
  checkerName: z.string().optional(),
  checkerScript: z.string().nullable().optional(),
  checkerConfig: z.any().optional(),
  checkerLanguageId: z.number().nullable().optional(),
  aggregatorType: z.enum(['BUILTIN', 'CUSTOM']).optional(),
  aggregatorName: z.string().optional(),
  aggregatorScript: z.string().nullable().optional(),
  aggregatorConfig: z.any().optional(),
  aggregatorLanguageId: z.number().nullable().optional(),
});

export const contestSettingsSchema = z.object({
  name: z.string().min(1),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
  isPublic: z.boolean(),
  scoreOrder: z.enum(['ASC', 'DESC']),
});

/** チームのメンバーが変えられる項目 */
export const teamProfileSchema = z.object({
  name: z.string().trim().min(1).max(50),
  color: z.string().regex(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i),
});

export const upsertTeamSchema = z.object({
  id: z.number().nullable(),
  name: z.string().optional(),
  color: z.string(),
  contestId: z.number(),
  userIds: z.array(z.string()).optional(),
});

export const upsertLanguageSchema = z.object({
  id: z.number().nullable(),
  name: z.string(),
  description: z.string(),
  dockerImageId: z.string(),
});

export const upsertTestCaseSchema = z.object({
  id: z.number().nullable(),
  problemId: z.number(),
  input: z.string(),
  output: z.string(),
  isSample: z.boolean(),
  checkerScript: z.string().nullable().optional(),
});

export const updateUserTeamSchema = z.object({
  userId: z.string(),
  teamIds: z.array(z.number()),
});

export type TeamInfo = {
  id: number;
  color: string;
  contestId: number;
};

export type UserInfo = {
  id: string;
  name: string;
  isAdmin: boolean;
  teams: TeamInfo[];
};

export type LanguageSummary = {
  id: number;
  name: string;
  description: string;
};

export type ProblemSummary = {
  id: number;
  title: string;
};

// --- Judge System Types ---

export const caseCheckerInputSchema = z.object({
  testCase: z.object({
    input: z.string(),
    expectedOutput: z.string(),
    isSample: z.boolean(),
  }),
  execution: z.object({
    stdout: z.string(),
    stderr: z.string(),
    exitCode: z.number(),
    durationMs: z.number(),
    timedOut: z.boolean(),
  }),
  config: z.any().optional(),
});

// 判定の結果。判定中 (WJ) と運営側の失敗 (IE) は、チェッカーからは返せない
const judgeStatusSchema = z.enum(['AC', 'WA', 'TLE', 'RE']);
export type JudgeStatus = z.infer<typeof judgeStatusSchema>;

export type CaseCheckerInput = z.infer<typeof caseCheckerInputSchema>;

export const caseCheckerOutputSchema = z.object({
  status: judgeStatusSchema,
  score: z.number().default(0), // 個別ケースの点数
  message: z.string().nullish(),
});
export type CaseCheckerOutput = z.infer<typeof caseCheckerOutputSchema>;

export type ScoreAggregatorInput = {
  submission: {
    id: number;
    codeLength: number;
    languageId: number;
  };
  results: {
    testCaseId: number;
    isSample: boolean;
    checkerResult: CaseCheckerOutput;
  }[];
  config: any; // Problem.aggregatorConfig
};

export const scoreAggregatorOutputSchema = z.object({
  status: judgeStatusSchema,
  finalScore: z.number().int().nullable().default(null),
  summaryMessage: z.string().nullish(),
});
export type ScoreAggregatorOutput = z.infer<typeof scoreAggregatorOutputSchema>;

export * from './board';
export * from './config';
export * from './contestTime';
