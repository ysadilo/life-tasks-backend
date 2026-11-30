import { BadRequestException, Injectable } from '@nestjs/common';
import { BoardRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ImagesService } from '../images/images.service';

/** `boardId → userId` for each shared board the owner hands over instead of deleting. */
export type HandOver = Record<string, string>;

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly images: ImagesService
  ) {}

  /**
   * Deletes the user and everything that is theirs. Owned boards named in `handOverTo` go to that
   * member (who becomes the owner); every other owned board is deleted for everyone. Memberships,
   * preferences, push subscriptions, agent connections and OAuth tokens cascade; tasks assigned to
   * them on boards that stay become unassigned.
   */
  async remove(userId: string, handOverTo: unknown = {}) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { ownedBoards: { include: { members: { select: { userId: true } } } } },
    });
    if (!user) return;

    const handOver = this.validHandOver(userId, handOverTo, user.ownedBoards);
    const handedIds = Object.keys(handOver);
    const deleted = user.ownedBoards.filter((b) => !(b.id in handOver));

    await this.prisma.$transaction([
      ...handedIds.flatMap((boardId) => [
        this.prisma.board.update({ where: { id: boardId }, data: { ownerId: handOver[boardId] } }),
        this.prisma.boardMember.update({
          where: { boardId_userId: { boardId, userId: handOver[boardId] } },
          data: { role: BoardRole.owner },
        }),
      ]),
      this.prisma.board.deleteMany({ where: { id: { in: deleted.map((b) => b.id) } } }),
      // Invites addressed to them; the ones they sent cascade with the user.
      this.prisma.boardInvite.deleteMany({ where: { email: { equals: user.email, mode: 'insensitive' } } }),
      // No relation to cascade through: half-finished agent sign-ins.
      this.prisma.oAuthCode.deleteMany({ where: { userId } }),
      this.prisma.oAuthRequest.deleteMany({ where: { userId } }),
      this.prisma.user.delete({ where: { id: userId } }),
    ]);

    const keys = [user.avatarKey, ...deleted.map((b) => b.coverKey)].filter((k): k is string => !!k);
    await Promise.all(keys.map((key) => this.images.remove(key)));
  }

  /** Each entry must name a shared board the user owns and another member of it. */
  private validHandOver(
    userId: string,
    raw: unknown,
    owned: { id: string; shared: boolean; members: { userId: string }[] }[]
  ) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BadRequestException('handOverTo must be an object of boardId → userId.');
    }
    const handOver: HandOver = {};
    for (const [boardId, to] of Object.entries(raw)) {
      const board = owned.find((b) => b.id === boardId);
      const ok = board?.shared && typeof to === 'string' && to !== userId && board.members.some((m) => m.userId === to);
      if (!ok) throw new BadRequestException(`Board ${boardId} can't be handed over to ${String(to)}.`);
      handOver[boardId] = to;
    }
    return handOver;
  }
}
