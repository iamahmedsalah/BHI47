import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type QueryFilter, Types } from 'mongoose';
import type { Model, PipelineStage } from 'mongoose';
import type { AuthenticatedUser } from '../../auth/types/authenticated-request';
import type {
  ControlPetitionNotificationsQueryDto,
  ReadControlPetitionNotificationDto,
} from '../dto/control-petition-notification.dto';
import { ControlPetition } from '../schemas/control-petition.schema';
import { ControlAccessService } from './control-access.service';

type Kind = ReadControlPetitionNotificationDto['kind'];
type BranchStage =
  | PipelineStage.Match
  | PipelineStage.Sort
  | PipelineStage.Limit
  | PipelineStage.Project;

interface Notice {
  _id: Types.ObjectId;
  kind: Kind;
  occurredAt: Date;
  courseCode: string;
  academicYear: string;
  semester: string;
  status: string;
  read: boolean;
}

const READ_COLLECTION = 'control_petition_notification_reads';
const EMPTY_CURSOR = '0:000000000000000000000000';
const PAGE_SIZE = 25;
const UPDATE_SIZE = 50;

function cursorFor(notice?: Notice) {
  return notice
    ? `${notice.occurredAt.getTime()}:${notice._id.toHexString()}`
    : EMPTY_CURSOR;
}

function compareCursor(
  cursor: string,
  dateField: string,
  operator: '$gt' | '$lt',
) {
  const [ms, id] = cursor.split(':');
  const date = new Date(Number(ms));
  return {
    $or: [
      { [dateField]: { [operator]: date } },
      { [dateField]: date, _id: { [operator]: new Types.ObjectId(id) } },
    ],
  };
}

@Injectable()
export class ControlPetitionNotificationsService {
  constructor(
    @InjectModel(ControlPetition.name)
    private readonly petitions: Model<ControlPetition>,
    private readonly access: ControlAccessService,
  ) {}

  private async audience(user: AuthenticatedUser) {
    const { canAccess, canApprovePetitions, canCreatePetitions } =
      this.access.getCapabilities(user);
    if (!canAccess || (!canApprovePetitions && !canCreatePetitions))
      throw new ForbiddenException();
    const scope = await this.access.petitionScope(user, {});
    const userId = new Types.ObjectId(user._id);
    return {
      submitted: canApprovePetitions
        ? {
            ...scope,
            requestedBy: { $ne: userId },
            requestedAt: { $type: 'date' },
          }
        : null,
      decided: canCreatePetitions
        ? { ...scope, requestedBy: userId, reviewedAt: { $type: 'date' } }
        : null,
    };
  }

  async list(
    user: AuthenticatedUser,
    query: ControlPetitionNotificationsQueryDto,
  ) {
    const audience = await this.audience(user);
    const branches: BranchStage[][] = [];
    for (const kind of ['submitted', 'decided'] as const) {
      const filter = audience[kind];
      if (!filter) continue;
      const dateField = kind === 'submitted' ? 'requestedAt' : 'reviewedAt';
      branches.push([
        {
          $match: query.after
            ? { $and: [filter, compareCursor(query.after, dateField, '$gt')] }
            : filter,
        },
        ...(query.after
          ? ([
              { $sort: { [dateField]: 1, _id: 1 } },
              { $limit: UPDATE_SIZE },
            ] as BranchStage[])
          : []),
        {
          $project: {
            kind: { $literal: kind },
            occurredAt: `$${dateField}`,
            courseCode: 1,
            academicYear: 1,
            semester: 1,
            status: 1,
            requesterSeenAt: 1,
          },
        },
      ]);
    }
    const pipeline: PipelineStage[] = [...branches[0]];
    if (branches[1])
      pipeline.push({
        $unionWith: {
          coll: this.petitions.collection.name,
          pipeline: branches[1],
        },
      });
    if (query.after)
      pipeline.push(
        { $sort: { occurredAt: 1, _id: 1 } },
        { $limit: UPDATE_SIZE },
      );
    pipeline.push(
      {
        $set: {
          receiptId: {
            $cond: [
              { $eq: ['$kind', 'submitted'] },
              { $concat: [`${user._id}:`, { $toString: '$_id' }] },
              null,
            ],
          },
        },
      },
      {
        $lookup: {
          from: READ_COLLECTION,
          localField: 'receiptId',
          foreignField: '_id',
          as: 'receipt',
        },
      },
      {
        $set: {
          read: {
            $cond: [
              { $eq: ['$kind', 'decided'] },
              { $ne: [{ $ifNull: ['$requesterSeenAt', null] }, null] },
              { $gt: [{ $size: '$receipt' }, 0] },
            ],
          },
        },
      },
      { $unset: ['receipt', 'receiptId', 'requesterSeenAt'] },
    );

    if (query.after) {
      const notices = await this.petitions.aggregate<Notice>(pipeline).exec();
      return {
        items: this.serialize(notices),
        latestCursor: notices.length ? cursorFor(notices.at(-1)) : query.after,
      };
    }

    const [{ items, latest, counts } = { items: [], latest: [], counts: [] }] =
      await this.petitions
        .aggregate<{
          items: Notice[];
          latest: Notice[];
          counts: { total: number; unreadCount: number }[];
        }>([
          ...pipeline,
          {
            $facet: {
              items: [
                ...(query.read === 'unread'
                  ? [{ $match: { read: false } }]
                  : []),
                ...(query.cursor
                  ? [
                      {
                        $match: compareCursor(
                          query.cursor,
                          'occurredAt',
                          '$lt',
                        ),
                      },
                    ]
                  : []),
                { $sort: { occurredAt: -1, _id: -1 } },
                { $limit: PAGE_SIZE + 1 },
              ],
              latest: [{ $sort: { occurredAt: -1, _id: -1 } }, { $limit: 1 }],
              counts: [
                {
                  $group: {
                    _id: null,
                    total: { $sum: 1 },
                    unreadCount: { $sum: { $cond: ['$read', 0, 1] } },
                  },
                },
              ],
            },
          },
        ])
        .exec();
    return {
      items: this.serialize(items.slice(0, PAGE_SIZE)),
      latestCursor: cursorFor(latest[0]),
      nextCursor:
        items.length > PAGE_SIZE ? cursorFor(items[PAGE_SIZE - 1]) : null,
      total: counts[0]?.total ?? 0,
      unreadCount: counts[0]?.unreadCount ?? 0,
    };
  }

  async markAllRead(user: AuthenticatedUser) {
    const { submitted, decided } = await this.audience(user);
    const now = new Date();
    if (decided) {
      await this.petitions.updateMany(
        {
          $and: [decided, { reviewedAt: { $lte: now }, requesterSeenAt: null }],
        } as QueryFilter<ControlPetition>,
        { $set: { requesterSeenAt: now } },
      );
    }
    if (submitted) {
      const receipts = this.petitions.db.collection<{
        _id: string;
        readAt: Date;
      }>(READ_COLLECTION);
      const cursor = this.petitions
        .find({
          $and: [submitted, { requestedAt: { $lte: now } }],
        } as QueryFilter<ControlPetition>)
        .select('_id')
        .lean()
        .cursor();
      const flush = (ids: string[]) =>
        receipts.bulkWrite(
          ids.map((_id) => ({
            updateOne: {
              filter: { _id },
              update: { $setOnInsert: { readAt: now } },
              upsert: true,
            },
          })),
        );
      const ids: string[] = [];
      for await (const row of cursor) {
        ids.push(user._id + ':' + String(row._id));
        if (ids.length === 500) await flush(ids.splice(0));
      }
      if (ids.length) await flush(ids);
    }
    return { read: true };
  }

  async markRead(
    user: AuthenticatedUser,
    { petitionId, kind }: ReadControlPetitionNotificationDto,
  ) {
    const audience = (await this.audience(user))[kind];
    if (!audience) throw new ForbiddenException();
    const filter = { ...audience, _id: new Types.ObjectId(petitionId) };
    if (!(await this.petitions.exists(filter as QueryFilter<ControlPetition>)))
      throw new NotFoundException();
    if (kind === 'decided') {
      await this.petitions.updateOne(
        { ...filter, requesterSeenAt: null } as QueryFilter<ControlPetition>,
        { $set: { requesterSeenAt: new Date() } },
      );
    } else {
      await this.petitions.db
        .collection<{ _id: string; readAt: Date }>(READ_COLLECTION)
        .updateOne(
          { _id: `${user._id}:${filter._id.toHexString()}` },
          { $setOnInsert: { readAt: new Date() } },
          { upsert: true },
        );
    }
    return { read: true };
  }

  private serialize(notices: Notice[]) {
    return notices.map(({ _id, occurredAt, ...notice }) => ({
      ...notice,
      petitionId: _id.toHexString(),
      occurredAt: occurredAt.toISOString(),
    }));
  }
}
