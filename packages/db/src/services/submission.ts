import { isUtf8 } from 'node:buffer';

import type { Prisma } from '../../prisma/generated/client/index';
import type { PrismaClient } from '../client';
import { toTeams, withTeams } from './user';

export type GetSubmissionsFilter = {
  userId?: string;
  userName?: string | { value: string; operator: string } | any;
  teamId?: number;
  problemId?: number | number[];
  languageId?: number | number[];
  contestId?: number;
  status?: string | string[];
  orderBy?: 'id' | 'submittedAt' | 'codeLength' | 'score';
  order?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
};

/** visible は利用者が見られる提出の条件。filter で選んだ条件とは別に、必ず加える */
export async function findSubmissions(
  prisma: PrismaClient,
  visible: Prisma.SubmissionWhereInput,
  filter: GetSubmissionsFilter = {}
) {
  const where: any = {};
  if (filter.userId) where.userId = filter.userId;

  if (filter.userName) {
    const nameVal = typeof filter.userName === 'object' ? filter.userName.value : filter.userName;
    const operator = typeof filter.userName === 'object' ? filter.userName.operator : 'contains';
    if (nameVal) {
      where.user = {
        name:
          operator === 'eq'
            ? { equals: nameVal, mode: 'insensitive' }
            : {
                contains: nameVal,
                mode: 'insensitive',
              },
      };
    }
  }

  if (filter.problemId) {
    where.problemId = Array.isArray(filter.problemId) ? { in: filter.problemId } : filter.problemId;
  }
  if (filter.languageId) {
    where.languageId = Array.isArray(filter.languageId)
      ? { in: filter.languageId }
      : filter.languageId;
  }
  if (filter.status) {
    const statuses = Array.isArray(filter.status) ? filter.status : [filter.status];
    if (statuses.includes('ALL') || statuses.length === 0) {
      // 'ALL' が含まれるか空ならフィルタしない
    } else {
      where.status = { in: statuses };
    }
  }
  if (filter.contestId) where.problem = { contestId: filter.contestId };
  if (filter.teamId) where.teamId = filter.teamId;

  const visibleWhere = { AND: [visible, where] };

  const orderBy: any = {};
  if (filter.orderBy) {
    orderBy[filter.orderBy] = filter.order ?? 'desc';
  } else {
    orderBy.submittedAt = 'desc';
  }

  const [submissions, total] = await prisma.$transaction([
    prisma.submission.findMany({
      where: visibleWhere,
      orderBy,
      take: filter.limit,
      skip: filter.offset,
      include: {
        user: { include: withTeams },
        problem: {
          include: {
            contest: true,
          },
        },
        language: true,
      },
    }),
    prisma.submission.count({ where: visibleWhere }),
  ]);

  return {
    items: submissions.map((sub) => {
      const { code: _, user: userWithMemberships, ...rest } = sub;
      const { memberships: __, ...user } = userWithMemberships;
      // ほかのコンテストのチームは返さない。限定公開のコンテストに参加することが分かってしまうため
      const teams = toTeams(userWithMemberships).filter(
        (team) => team.contestId === sub.problem.contestId
      );
      return { ...rest, user: { ...user, teams } };
    }),
    total,
  };
}

/** 見られない提出は、存在しないときと同じ null を返す */
export async function findSubmissionDetail(
  prisma: PrismaClient,
  visible: Prisma.SubmissionWhereInput,
  id: number
) {
  const submission = await prisma.submission.findFirst({
    where: { AND: [visible, { id }] },
    include: {
      language: true,
      user: true,
      problem: {
        include: {
          contest: true,
        },
      },
      executions: {
        include: {
          testcase: true,
        },
        orderBy: {
          testcaseId: 'asc',
        },
      },
    },
  });

  if (!submission) return null;

  const buffer = Buffer.from(submission.code);
  const isBinary = !isUtf8(buffer);

  // フロントエンドで扱いやすい形式に変換
  const { code: _, ...rest } = submission;
  return {
    ...rest,
    codeText: isBinary ? null : buffer.toString('utf8'),
    codeBase64: buffer.toString('base64'),
    isBinary,
  };
}

export async function createSubmission(
  prisma: PrismaClient,
  data: {
    code: string;
    isBase64?: boolean;
    languageId: number;
    userId: string;
    problemId: number;
  }
) {
  const codeBuffer = data.isBase64
    ? Buffer.from(data.code, 'base64')
    : Buffer.from(data.code, 'utf8');

  return await prisma.$transaction(async (tx) => {
    // 所属の変更 (web の membership.ts) と同時に行われても、どちらかが先に終わった状態で記録する
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${data.userId} FOR SHARE`;
    const team = await tx.team.findFirst({
      where: {
        members: { some: { userId: data.userId } },
        contest: { problems: { some: { id: data.problemId } } },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return await tx.submission.create({
      data: {
        code: codeBuffer,
        codeLength: codeBuffer.length,
        submittedAt: new Date(),
        score: null,
        languageId: data.languageId,
        userId: data.userId,
        problemId: data.problemId,
        teamId: team?.id,
      },
    });
  });
}
