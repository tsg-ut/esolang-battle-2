import { getAvatarUrl } from '@/utils/user';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import {
  MAX_AVATAR_DATA_URL_LENGTH,
  newPasswordSchema,
  parseAvatarDataUrl,
  registerSchema,
} from '@esolang-battle/common';
import { registerUser } from '@esolang-battle/db';

import { visibleContests } from '../authorization/contest';
import { protectedProcedure, publicProcedure, router } from '../trpc';

export const userRouter = router({
  me: publicProcedure.query(({ ctx }) => {
    if (!ctx.user) return null;
    return {
      ...ctx.user,
      image: getAvatarUrl(ctx.user.id, !!ctx.user.image),
    };
  }),
  getMeFull: protectedProcedure.query(async ({ ctx }) => {
    const user = await ctx.prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        providerImage: true,
        password: true,
        accounts: { select: { provider: true } },
      },
    });
    if (!user) return null;
    const { password, ...rest } = user;
    return {
      ...rest,
      image: getAvatarUrl(user.id, !!user.image),
      hasPassword: !!password,
    };
  }),
  updateMe: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).optional(),
        image: z.string().max(MAX_AVATAR_DATA_URL_LENGTH).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // 画像は許可した形式のデータURLか、自分のプロバイダ画像のみ受け付ける
      if (input.image !== undefined && !parseAvatarDataUrl(input.image)) {
        const user = await ctx.prisma.user.findUnique({
          where: { id: ctx.user.id },
          select: { providerImage: true },
        });
        if (input.image !== user?.providerImage) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'PNG, JPEG, GIF, WebP の画像のみ設定できます',
          });
        }
      }

      await ctx.prisma.user.update({
        where: { id: ctx.user.id },
        data: input,
      });
      return { success: true };
    }),
  updatePassword: protectedProcedure
    .input(
      z.object({
        currentPassword: z.string().optional(),
        newPassword: newPasswordSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const user = await ctx.prisma.user.findUnique({
        where: { id: ctx.user.id },
        select: { password: true },
      });

      if (!user) throw new Error('User not found');

      const bcrypt = await import('bcryptjs');

      // すでにパスワードがある場合は、現在のパスワードを検証
      if (user.password) {
        if (!input.currentPassword) throw new Error('現在のパスワードが必要です');
        const ok = await bcrypt.default.compare(input.currentPassword, user.password);
        if (!ok) throw new Error('現在のパスワードが正しくありません');
      }

      const hashedPassword = await bcrypt.default.hash(input.newPassword, 10);
      await ctx.prisma.user.update({
        where: { id: ctx.user.id },
        data: { password: hashedPassword },
      });

      return { success: true };
    }),
  revertToProviderImage: protectedProcedure.mutation(async ({ ctx }) => {
    const user = await ctx.prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: { providerImage: true },
    });
    if (!user?.providerImage) throw new Error('Provider image not found');
    await ctx.prisma.user.update({
      where: { id: ctx.user.id },
      data: { image: user.providerImage },
    });
    return { success: true };
  }),
  register: publicProcedure.input(registerSchema).mutation(async ({ ctx, input }) => {
    return await registerUser(ctx.prisma, input.email, input.name, input.password);
  }),
  getUserProfile: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const user = await ctx.prisma.user.findUnique({
        where: { id: input.id },
        select: {
          id: true,
          name: true,
          image: true,
          createdAt: true,
          memberships: {
            where: { team: { contest: visibleContests(ctx.user) } },
            orderBy: { teamId: 'asc' },
            select: { team: { include: { contest: true } } },
          },
        },
      });
      if (!user) return null;
      const { memberships, ...profile } = user;
      return {
        ...profile,
        teams: memberships.map(({ team }) => team),
        image: getAvatarUrl(user.id, !!user.image),
      };
    }),
});
