import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Recurrence, RecurrenceUnit, Task, TaskStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ResolveMissedAction, UpdateTaskDto } from './task.dto';
import { customRecurrenceError, occursOn, previousOccurrenceBefore } from './recurrence.util';
import { notifyError } from './reminder.util';

export interface FindTasksFilter {
  boardId: string;
  status?: TaskStatus;
  from?: Date;
  to?: Date;
  /** When true, return recurring series regardless of status; when a status is
   *  given without this flag, recurring series are excluded from that list. */
  recurring?: boolean;
  /** Caller's local calendar day ("today"). Drives the lazy today→needs_triage
   *  rollover and recurring missed-occurrence detection below — both run as a
   *  side effect of listing, on whichever page the caller happens to load first. */
  today?: Date;
}

function startOfUTCDay(date: Date): Date {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * When a task counts as finished: now, except a leftover sorted out of Triage as done, which credits the day it sat
 * on Today (`todayDate`) rather than the day it was sorted.
 * ponytail: noon UTC of that day lands on the right local date for UTC-11…+11; store the user's zone if +12…+14 matter.
 */
function completionDay(task: Pick<Task, 'status' | 'todayDate'>): Date {
  if (task.status !== TaskStatus.needs_triage || !task.todayDate) return new Date();
  const noon = startOfUTCDay(task.todayDate);
  noon.setUTCHours(12);
  return noon;
}

@Injectable()
export class TasksService {
  constructor(private readonly prisma: PrismaService) {}

  async findMany(filter: FindTasksFilter) {
    if (filter.today) {
      await Promise.all([
        this.rolloverStaleToday(filter.boardId, filter.today),
        this.promoteDueTasks(filter.boardId, filter.today),
        this.detectMissedOccurrences(filter.boardId, filter.today),
      ]);
    }

    const where: Prisma.TaskWhereInput = { boardId: filter.boardId };

    if (filter.recurring) {
      where.recurrence = { not: null };
      return this.prisma.task.findMany({ where, orderBy: { dueDate: 'asc' } });
    }

    // Calendar range: virtual occurrences are expanded client-side, so return the
    // recurring series whose active window overlaps the range, plus one-off tasks
    // matching by due / completion / mounted day.
    if (filter.from || filter.to) {
      const range = {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      };
      where.OR = [
        { recurrence: null, dueDate: range },
        { recurrence: null, completedAt: range },
        { recurrence: null, todayDate: range },
        {
          recurrence: { not: null },
          ...(filter.to ? { dueDate: { lte: filter.to } } : {}),
          ...(filter.from ? { OR: [{ recurrenceEndDate: null }, { recurrenceEndDate: { gte: filter.from } }] } : {}),
        },
      ];
      return this.prisma.task.findMany({ where, orderBy: { dueDate: 'asc' } });
    }

    // Board lists never show recurring series — their occurrences live on the calendar.
    where.recurrence = null;
    if (filter.status) where.status = filter.status;

    return this.prisma.task.findMany({ where, orderBy: { dueDate: 'asc' } });
  }

  /** Undone, non-recurring Today tasks whose day has passed fall back to Triage. */
  private async rolloverStaleToday(boardId: string, today: Date) {
    await this.prisma.task.updateMany({
      where: {
        boardId,
        status: TaskStatus.today,
        recurrence: null,
        // A null todayDate (moved to Today before it was recorded) is stale too.
        OR: [{ todayDate: null }, { todayDate: { lt: startOfUTCDay(today) } }],
      },
      data: { status: TaskStatus.needs_triage },
    });
  }

  /** A one-off backlog task surfaces on Today once its due date arrives (recurring series stay virtual). */
  private async promoteDueTasks(boardId: string, today: Date) {
    const day = startOfUTCDay(today);
    await this.prisma.task.updateMany({
      where: { boardId, status: TaskStatus.backlog, recurrence: null, dueDate: { lte: day } },
      data: { status: TaskStatus.today, todayDate: day },
    });
  }

  /**
   * Flags a recurring task's most recent undone occurrence as missed once its
   * day has passed and the series has no occurrence today (a daily task never
   * gets flagged — it's already back on Today). Auto-clears once a new
   * occurrence day arrives, since the series is "already in today's view" again.
   */
  private async detectMissedOccurrences(boardId: string, today: Date) {
    const day = startOfUTCDay(today);
    const recurring = await this.prisma.task.findMany({ where: { boardId, recurrence: { not: null } } });

    await Promise.all(
      recurring.map((task) => {
        if (occursOn(task, day)) {
          if (task.missedDates.length === 0) return null;
          return this.prisma.task.update({ where: { id: task.id }, data: { missedDates: [] } });
        }
        if (task.missedDates.length > 0) return null;

        const missed = previousOccurrenceBefore(task, day);
        if (!missed) return null;
        const isDone = task.completedDates.some((d) => startOfUTCDay(d).getTime() === missed.getTime());
        if (isDone) return null;
        const alreadyResolved =
          task.lastResolvedMissedOccurrence &&
          missed.getTime() <= startOfUTCDay(task.lastResolvedMissedOccurrence).getTime();
        if (alreadyResolved) return null;

        return this.prisma.task.update({ where: { id: task.id }, data: { missedDates: [missed] } });
      })
    );
  }

  async findOne(id: string, boardId?: string) {
    const task = await this.prisma.task.findUnique({ where: { id } });
    if (!task || (boardId && task.boardId !== boardId)) {
      throw new NotFoundException(`Task ${id} not found`);
    }
    return task;
  }

  create(boardId: string, data: Prisma.TaskUncheckedCreateWithoutBoardInput, today = new Date()) {
    if (data.recurrence && !data.dueDate) {
      throw new BadRequestException('A recurring task needs a start date (dueDate).');
    }
    const customError =
      customRecurrenceError(data.recurrence, data.recurrenceInterval, data.recurrenceUnit) ?? notifyError(data);
    if (customError) throw new BadRequestException(customError);
    if (data.recurrence) {
      // A recurring series is not a board item; keep it off Today / Done.
      data = { ...data, status: TaskStatus.backlog, todayDate: null };
    } else {
      const promo = this.dueTodayPromotion(data.dueDate, (data.status as TaskStatus) ?? TaskStatus.backlog, today);
      if (promo) data = { ...data, ...promo };
    }
    const insert = () => this.prisma.task.create({ data: { ...data, boardId } });
    return data.assigneeId ? this.assertAssignable(boardId, data.assigneeId).then(insert) : insert();
  }

  /** Tasks can only be handed to someone who is on the board. */
  private async assertAssignable(boardId: string, assigneeId?: string | null) {
    if (!assigneeId) return;
    const member = await this.prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId, userId: assigneeId } },
    });
    if (!member) throw new BadRequestException('Assignee is not a member of this board.');
  }

  /** A one-off task due today (or earlier) belongs on Today, not the backlog. */
  private dueTodayPromotion(
    dueDate: Prisma.TaskUncheckedCreateWithoutBoardInput['dueDate'],
    status: TaskStatus,
    now: Date
  ): { status: TaskStatus; todayDate: Date } | null {
    if (!dueDate || status !== TaskStatus.backlog) return null;
    const today = startOfUTCDay(now);
    if (startOfUTCDay(new Date(dueDate as string)) > today) return null;
    return { status: TaskStatus.today, todayDate: today };
  }

  async update(id: string, dto: UpdateTaskDto, boardId?: string, today = new Date()) {
    const current = await this.findOne(id, boardId);
    if (current.status === TaskStatus.done && dto.assigneeId !== undefined && dto.assigneeId !== current.assigneeId) {
      throw new BadRequestException('A done task cannot be reassigned.');
    }
    await this.assertAssignable(current.boardId, dto.assigneeId);

    if (dto.occurrenceDate !== undefined) {
      return this.toggleOccurrence(current.id, dto.occurrenceDate, dto.occurrenceDone ?? true, dto);
    }

    if (dto.resolveMissedAction !== undefined) {
      return this.resolveMissed(current, dto.resolveMissedAction);
    }

    const { occurrenceDone: _od, occurrenceDate: _oda, occurrenceFeeling: _of, occurrenceMinutes: _om, ...rest } = dto;
    let data: Prisma.TaskUncheckedUpdateInput = { ...rest };

    const recurrence = 'recurrence' in data ? data.recurrence : current.recurrence;
    const dueDate = 'dueDate' in data ? data.dueDate : current.dueDate;
    if (recurrence && !dueDate) {
      throw new BadRequestException('A recurring task needs a start date (dueDate).');
    }
    const customError = customRecurrenceError(
      recurrence as Recurrence | null,
      ('recurrenceInterval' in data ? data.recurrenceInterval : current.recurrenceInterval) as number | null,
      ('recurrenceUnit' in data ? data.recurrenceUnit : current.recurrenceUnit) as RecurrenceUnit | null
    );
    if (customError) throw new BadRequestException(customError);
    const reminderError = notifyError({
      notifyDaysBefore: 'notifyDaysBefore' in dto ? dto.notifyDaysBefore : current.notifyDaysBefore,
      notifyTime: 'notifyTime' in dto ? dto.notifyTime : current.notifyTime,
      notifyTimeZone: 'notifyTimeZone' in dto ? dto.notifyTimeZone : current.notifyTimeZone,
    });
    if (reminderError) throw new BadRequestException(reminderError);
    // A new reminder setting or due date re-arms the reminder.
    if (['notifyDaysBefore', 'notifyTime', 'notifyTimeZone', 'dueDate'].some((k) => k in dto)) {
      data.lastNotifiedFor = null;
    }
    if (recurrence) {
      data = { ...data, status: TaskStatus.backlog, todayDate: null };
    } else {
      const promo = this.dueTodayPromotion(
        ('dueDate' in data ? data.dueDate : current.dueDate) as Prisma.TaskUncheckedCreateWithoutBoardInput['dueDate'],
        (data.status as TaskStatus) ?? current.status,
        today
      );
      if (promo) data = { ...data, ...promo };
    }

    if (typeof data.status === 'string' && data.status !== current.status) {
      data.completedAt = data.status === TaskStatus.done ? completionDay(current) : null;
      // The check-in belongs to the completion: reopening a task discards it.
      if (data.status !== TaskStatus.done) data = { ...data, feeling: null, actualMinutes: null };
      // Entering Today stamps the day it was taken in work (drives rollover and the calendar); a dropped task
      // keeps the day it sat on Today, or takes today when it never had one, so the calendar can still show it.
      if (data.status === TaskStatus.today && !('todayDate' in dto)) data.todayDate = startOfUTCDay(today);
      if (data.status === TaskStatus.dropped && !current.todayDate) data.todayDate = startOfUTCDay(today);
    }
    return this.prisma.task.update({ where: { id }, data });
  }

  /**
   * Resolves a recurring task's flagged missed occurrence (always the single
   * entry in missedDates — see the field comment on the schema). Doesn't touch
   * the series' recurrence/recurrenceEndDate.
   */
  private resolveMissed(task: Task, action: ResolveMissedAction) {
    const missed = task.missedDates[0];
    if (!missed) return task;

    const data: Prisma.TaskUncheckedUpdateInput = { missedDates: [], lastResolvedMissedOccurrence: missed };
    switch (action) {
      case ResolveMissedAction.done:
        data.completedDates = [...task.completedDates, missed];
        break;
      case ResolveMissedAction.addToday:
        data.extraTodayDates = [...task.extraTodayDates, startOfUTCDay(new Date())];
        break;
      case ResolveMissedAction.dismiss:
        break;
    }
    return this.prisma.task.update({ where: { id: task.id }, data });
  }

  private async toggleOccurrence(
    id: string,
    isoDate: string,
    done: boolean,
    checkin: Pick<UpdateTaskDto, 'occurrenceFeeling' | 'occurrenceMinutes'> = {}
  ) {
    const day = startOfUTCDay(new Date(isoDate));
    const task = await this.prisma.task.findUnique({ where: { id } });
    const others = (task?.completedDates ?? []).filter((d) => startOfUTCDay(d).getTime() !== day.getTime());
    return this.prisma.task.update({
      where: { id },
      data: {
        completedDates: done ? [...others, day] : others,
        occurrenceCheckins: this.nextCheckins(task?.occurrenceCheckins, day, done, checkin),
      },
    });
  }

  /** Un-ticking discards the day's check-in; omitted fields keep their saved value, null clears them. */
  private nextCheckins(
    saved: Prisma.JsonValue | undefined,
    day: Date,
    done: boolean,
    { occurrenceFeeling, occurrenceMinutes }: Pick<UpdateTaskDto, 'occurrenceFeeling' | 'occurrenceMinutes'>
  ): Prisma.InputJsonObject {
    const { [day.toISOString().slice(0, 10)]: prev, ...rest } = (saved ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    if (!done) return rest as Prisma.InputJsonObject;
    const next = {
      feeling: occurrenceFeeling === undefined ? prev?.feeling : occurrenceFeeling,
      actualMinutes: occurrenceMinutes === undefined ? prev?.actualMinutes : occurrenceMinutes,
    };
    const filled = Object.fromEntries(Object.entries(next).filter(([, v]) => v != null));
    return (
      Object.keys(filled).length ? { ...rest, [day.toISOString().slice(0, 10)]: filled } : rest
    ) as Prisma.InputJsonObject;
  }

  async remove(id: string, boardId?: string) {
    await this.findOne(id, boardId);
    await this.prisma.task.delete({ where: { id } });
  }
}
