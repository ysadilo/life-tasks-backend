import { Injectable, Logger } from '@nestjs/common';
import { ActivityType, Task, TaskStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Language, NotificationsService, PushPayload } from '../notifications/notifications.service';
import type { UpdateTaskDto } from '../tasks/task.dto';

export interface ActivityEvent {
  type: ActivityType;
  targetUserId?: string | null;
}

/** What a task update means for the feed: finishing it and/or handing it to someone. */
export function eventsForUpdate(before: Task, after: Task, dto: UpdateTaskDto): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  const finishedOccurrence =
    dto.occurrenceDate !== undefined && dto.occurrenceSkipped === undefined && dto.occurrenceDone !== false;
  const finishedTask = before.status !== TaskStatus.done && after.status === TaskStatus.done;
  if (finishedOccurrence || finishedTask) events.push({ type: ActivityType.finished });
  if (before.assigneeId !== after.assigneeId) {
    events.push({ type: ActivityType.assigned, targetUserId: after.assigneeId });
  }
  return events;
}

const FEED_LIMIT = 20;

const localPart = (email: string | undefined) => (email ?? '').split('@')[0];

/** One-line wording for a push, from `recipientId`'s point of view ("to you" vs "to Max"). Matches the in-app feed. */
export function pushBody(
  event: ActivityEvent,
  actor: string,
  task: string,
  target: string,
  recipientId: string,
  language: Language
): string {
  if (language === 'uk') {
    switch (event.type) {
      case ActivityType.added:
        return `${actor}: додано ${task}`;
      case ActivityType.finished:
        return `${actor}: виконано ${task}`;
      case ActivityType.assigned:
        if (!event.targetUserId) return `${actor}: з ${task} знято виконавця`;
        return event.targetUserId === recipientId
          ? `${actor}: ${task} тепер у вас`
          : `${actor}: ${task} призначено для ${target}`;
    }
  }
  switch (event.type) {
    case ActivityType.added:
      return `${actor} added ${task}`;
    case ActivityType.finished:
      return `${actor} finished ${task}`;
    case ActivityType.assigned:
      if (!event.targetUserId) return `${actor} unassigned ${task}`;
      return event.targetUserId === recipientId
        ? `${actor} assigned ${task} to you`
        : `${actor} assigned ${task} to ${target}`;
  }
}

@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService
  ) {}

  async findRecent(boardId: string) {
    const rows = await this.prisma.activity.findMany({
      where: { boardId },
      orderBy: { createdAt: 'desc' },
      take: FEED_LIMIT,
      include: { actor: { select: { email: true } }, target: { select: { email: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      taskTitle: row.taskTitle,
      taskId: row.taskId,
      actorId: row.actorId,
      actorEmail: row.actor.email,
      targetUserId: row.targetUserId,
      targetEmail: row.target?.email ?? null,
      createdAt: row.createdAt,
    }));
  }

  async recordAdded(boardId: string, actorId: string, task: Task) {
    await this.record(boardId, actorId, task, [{ type: ActivityType.added }]);
  }

  async recordUpdate(boardId: string, actorId: string, before: Task, after: Task, dto: UpdateTaskDto) {
    await this.record(boardId, actorId, after, eventsForUpdate(before, after, dto));
  }

  /** Only shared boards keep a feed — a personal board's "activity" would just be you. */
  private async record(boardId: string, actorId: string, task: Task, events: ActivityEvent[]) {
    if (events.length === 0) return;
    // Best effort: the task change is already saved, so a feed failure must not turn it into an error.
    try {
      const board = await this.prisma.board.findUnique({
        where: { id: boardId },
        select: { shared: true, name: true },
      });
      if (!board?.shared) return;
      await this.prisma.activity.createMany({
        data: events.map((event) => ({
          boardId,
          actorId,
          taskTitle: task.title,
          taskId: task.id,
          type: event.type,
          targetUserId: event.targetUserId ?? null,
        })),
      });
      await this.push(boardId, board.name, actorId, task, events);
    } catch (error) {
      this.logger.error(
        `Could not record activity on board ${boardId}`,
        error instanceof Error ? error.stack : String(error)
      );
    }
  }

  private async push(boardId: string, boardName: string, actorId: string, task: Task, events: ActivityEvent[]) {
    const ids = [actorId, ...events.map((e) => e.targetUserId).filter((id): id is string => !!id)];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
    const name = (id: string | null | undefined) => localPart(users.find((u) => u.id === id)?.email);
    for (const event of events) {
      await this.notifications.notifyBoard(boardId, actorId, task.assigneeId, (recipientId, language): PushPayload => ({
        title: boardName,
        body: pushBody(event, name(actorId), task.title, name(event.targetUserId), recipientId, language),
        tag: `${boardId}:${event.type}:${task.title}`,
        url: `/today?task=${task.id}&board=${boardId}`,
      }));
    }
  }
}
