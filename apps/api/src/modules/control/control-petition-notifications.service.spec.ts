import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PERMISSIONS } from '@student-portal/shared';
import { Types } from 'mongoose';
import type { AuthenticatedUser } from '../auth/types/authenticated-request';
import { ControlAccessService } from './services/control-access.service';
import { ControlPetitionNotificationsService } from './services/control-petition-notifications.service';

const userId = new Types.ObjectId();
const petitionId = new Types.ObjectId();
const courseId = new Types.ObjectId();
const reviewer = {
  _id: String(userId),
  role: 'staff',
  permissions: [
    PERMISSIONS.CONTROL_ACCESS,
    PERMISSIONS.CONTROL_PETITIONS_APPROVE,
  ],
} as AuthenticatedUser;
const requester = {
  ...reviewer,
  permissions: [
    PERMISSIONS.CONTROL_ACCESS,
    PERMISSIONS.CONTROL_PETITIONS_CREATE,
  ],
};

function build() {
  const access = new ControlAccessService({} as never, {} as never);
  jest.spyOn(access, 'petitionScope').mockResolvedValue({ courseId });
  const receipts = { updateOne: jest.fn().mockResolvedValue({}) };
  const petitions = {
    collection: { name: 'control_petitions' },
    aggregate: jest.fn((_pipeline: unknown[]) => ({
      exec: () => Promise.resolve([]),
    })),
    updateMany: jest.fn().mockResolvedValue({}),
    exists: jest.fn().mockResolvedValue({ _id: petitionId }),
    updateOne: jest.fn().mockResolvedValue({}),
    db: { collection: jest.fn(() => receipts) },
  };
  return {
    service: new ControlPetitionNotificationsService(
      petitions as never,
      access,
    ),
    petitions,
    receipts,
  };
}

describe('Control petition notifications', () => {
  it('marks only the signed-in requester’s scoped decisions as read', async () => {
    const { service, petitions, receipts } = build();
    await service.markAllRead(requester);
    expect(petitions.updateMany).toHaveBeenCalledWith(
      {
        $and: [
          expect.objectContaining({ courseId, requestedBy: userId }),
          expect.objectContaining({ requesterSeenAt: null }),
        ],
      },
      { $set: { requesterSeenAt: expect.any(Date) } },
    );
    expect(receipts.updateOne).not.toHaveBeenCalled();
  });

  it('uses a scoped cursor query for reviewer updates without calculating inbox totals', async () => {
    const { service, petitions } = build();
    const after = `1000:${petitionId.toHexString()}`;
    await expect(service.list(reviewer, { after })).resolves.toEqual({
      items: [],
      latestCursor: after,
    });
    const pipeline = petitions.aggregate.mock.calls[0][0];
    expect(pipeline[0]).toEqual({
      $match: {
        $and: [
          {
            courseId,
            requestedBy: { $ne: userId },
            requestedAt: { $type: 'date' },
          },
          {
            $or: [
              { requestedAt: { $gt: new Date(1000) } },
              { requestedAt: new Date(1000), _id: { $gt: petitionId } },
            ],
          },
        ],
      },
    });
    expect(pipeline).not.toContainEqual(
      expect.objectContaining({ $facet: expect.anything() }),
    );
  });

  it('blocks reading out-of-scope notices and persists read state only for the authorized user', async () => {
    const { service, petitions, receipts } = build();
    await expect(
      service.markRead(requester, {
        petitionId: String(petitionId),
        kind: 'submitted',
      }),
    ).rejects.toThrow(ForbiddenException);
    petitions.exists.mockResolvedValueOnce(null);
    await expect(
      service.markRead(reviewer, {
        petitionId: String(petitionId),
        kind: 'submitted',
      }),
    ).rejects.toThrow(NotFoundException);
    expect(receipts.updateOne).not.toHaveBeenCalled();
    await service.markRead(reviewer, {
      petitionId: String(petitionId),
      kind: 'submitted',
    });
    expect(receipts.updateOne).toHaveBeenCalledWith(
      { _id: `${userId.toHexString()}:${petitionId.toHexString()}` },
      { $setOnInsert: { readAt: expect.any(Date) } },
      { upsert: true },
    );
    await service.markRead(requester, {
      petitionId: String(petitionId),
      kind: 'decided',
    });
    expect(petitions.updateOne).toHaveBeenCalledWith(
      {
        _id: petitionId,
        courseId,
        requestedBy: userId,
        reviewedAt: { $type: 'date' },
        requesterSeenAt: null,
      },
      { $set: { requesterSeenAt: expect.any(Date) } },
    );
  });

  it('rejects users with general notifications permission alone', async () => {
    const { service, petitions } = build();
    await expect(
      service.list(
        {
          ...reviewer,
          permissions: [
            PERMISSIONS.CONTROL_ACCESS,
            PERMISSIONS.NOTIFICATIONS_READ,
          ],
        },
        {},
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(petitions.aggregate).not.toHaveBeenCalled();
  });
});
