import { BadRequestException } from '@nestjs/common';
import { AccountService } from './account.service';
import { PrismaService } from '../prisma/prisma.service';
import { ImagesService } from '../images/images.service';

const op = (name: string) => jest.fn((args) => ({ op: name, args }));
const prisma = {
  user: { findUnique: jest.fn(), delete: op('user.delete') },
  board: { update: op('board.update'), deleteMany: op('board.deleteMany') },
  boardMember: { update: op('boardMember.update') },
  boardInvite: { deleteMany: op('boardInvite.deleteMany') },
  oAuthCode: { deleteMany: op('oAuthCode.deleteMany') },
  oAuthRequest: { deleteMany: op('oAuthRequest.deleteMany') },
  $transaction: jest.fn(),
} as unknown as PrismaService;
const images = { remove: jest.fn() } as unknown as ImagesService;
const service = new AccountService(prisma, images);

const members = (...ids: string[]) => ids.map((userId) => ({ userId }));
const user = {
  id: 'me',
  email: 'me@x.io',
  avatarKey: 'u/a.jpg',
  ownedBoards: [
    { id: 'personal', shared: false, coverKey: null, members: members('me') },
    { id: 'home', shared: true, coverKey: 'b/home.jpg', members: members('me', 'max', 'anna') },
    { id: 'club', shared: true, coverKey: 'b/club.jpg', members: members('me', 'zoe') },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(user);
});

describe('AccountService.remove', () => {
  it('hands chosen boards over, deletes the rest, then the user and their images', async () => {
    await service.remove('me', { home: 'max' });

    expect(prisma.board.update).toHaveBeenCalledWith({ where: { id: 'home' }, data: { ownerId: 'max' } });
    expect(prisma.boardMember.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { boardId_userId: { boardId: 'home', userId: 'max' } },
        data: { role: 'owner' },
      })
    );
    expect(prisma.board.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['personal', 'club'] } } });
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'me' } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect((images.remove as jest.Mock).mock.calls.flat()).toEqual(['u/a.jpg', 'b/club.jpg']);
  });

  it('deletes every owned board when nothing is handed over', async () => {
    await service.remove('me');
    expect(prisma.board.update).not.toHaveBeenCalled();
    expect(prisma.board.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['personal', 'home', 'club'] } } });
  });

  it.each([
    ['a personal board', { personal: 'max' }],
    ['a non-member', { home: 'zoe' }],
    ['themselves', { home: 'me' }],
    ['a board they do not own', { other: 'max' }],
    ['a non-object', ['home']],
  ])('refuses to hand over to %s, deleting nothing', async (_, handOverTo) => {
    await expect(service.remove('me', handOverTo)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('is a no-op for a user that does not exist', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    await service.remove('ghost');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
