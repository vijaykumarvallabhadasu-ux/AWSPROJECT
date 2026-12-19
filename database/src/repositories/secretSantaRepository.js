'use strict';

const { getTableConfig } = require('../config/tables');
const { createDynamoDocClient, getDynamoSdkCommands } = require('../clients/dynamoClient');

/**
 * Validates that a set of generated Secret Santa assignments has no self-assignments,
 * no duplicate givers or recipients, and obeys all event restrictions.
 *
 * @param {Array<{ giverId: string, recipientId: string }>} assignments
 * @param {Array<{ giverId: string, excludedRecipientId: string }>} restrictions
 */
function validateAssignmentConsistency(assignments, restrictions = []) {
  const seenGivers = new Set();
  const seenRecipients = new Set();
  const blockedPairs = new Set(
    restrictions.map((r) => `${r.giverId}::${r.excludedRecipientId}`)
  );

  for (const pair of assignments) {
    if (!pair || !pair.giverId || !pair.recipientId) {
      const err = new Error('Each assignment must include giverId and recipientId.');
      err.name = 'InvalidAssignmentError';
      err.statusCode = 400;
      throw err;
    }
    if (pair.giverId === pair.recipientId) {
      const err = new Error(`Self-assignment is not allowed for giver ${pair.giverId}.`);
      err.name = 'SelfAssignmentError';
      err.statusCode = 422;
      throw err;
    }
    if (seenGivers.has(pair.giverId)) {
      const err = new Error(`Duplicate giverId in assignments: ${pair.giverId}.`);
      err.name = 'DuplicateAssignmentError';
      err.statusCode = 422;
      throw err;
    }
    if (seenRecipients.has(pair.recipientId)) {
      const err = new Error(`Duplicate recipientId in assignments: ${pair.recipientId}.`);
      err.name = 'DuplicateAssignmentError';
      err.statusCode = 422;
      throw err;
    }
    if (blockedPairs.has(`${pair.giverId}::${pair.recipientId}`)) {
      const err = new Error(
        `Assignment ${pair.giverId} -> ${pair.recipientId} violates an organizer restriction.`
      );
      err.name = 'RestrictionViolationError';
      err.statusCode = 422;
      throw err;
    }
    seenGivers.add(pair.giverId);
    seenRecipients.add(pair.recipientId);
  }
}

/**
 * Creates the DynamoDB repository implementing Member 3's exact backend repository
 * contract with conditional writes, invite-code uniqueness locks, capacity checks,
 * and transactional assignment/dropout consistency.
 *
 * @param {{ docClient?: any, sdk?: any, config?: any }} [deps={}]
 */
function createDatabaseRepository(deps = {}) {
  const cfg = deps.config || getTableConfig();
  const { tables, keys } = cfg;
  const docClient = deps.docClient || createDynamoDocClient({ region: cfg.awsRegion, endpoint: cfg.dynamoEndpoint });
  const sdk = deps.sdk || getDynamoSdkCommands();

  const {
    GetCommand,
    PutCommand,
    QueryCommand,
    UpdateCommand,
    BatchWriteCommand,
    TransactWriteCommand
  } = sdk;

  function buildKeySignature(keyObj) {
    return Object.keys(keyObj)
      .sort()
      .map((k) => `${k}=${String(keyObj[k])}`)
      .join('|');
  }

  async function executeBatchOrTransaction(tableName, deleteKeys, putItems, keyFields) {
    // DynamoDB forbids multiple operations (e.g. Delete + Put) on the same primary key
    // inside a single TransactWrite or BatchWrite request. A Put overwrites existing keys,
    // so only delete keys not present in putItems.
    const putSignatures = new Set(
      putItems.map((item) => {
        const keyOnly = {};
        for (const field of keyFields) {
          keyOnly[field] = item[field];
        }
        return buildKeySignature(keyOnly);
      })
    );

    const staleDeleteKeys = deleteKeys.filter(
      (keyObj) => !putSignatures.has(buildKeySignature(keyObj))
    );

    const totalOps = staleDeleteKeys.length + putItems.length;
    if (totalOps === 0) return;

    if (TransactWriteCommand && totalOps <= 100) {
      const transactItems = [
        ...staleDeleteKeys.map((Key) => ({
          Delete: { TableName: tableName, Key }
        })),
        ...putItems.map((Item) => ({
          Put: { TableName: tableName, Item }
        }))
      ];
      await docClient.send(new TransactWriteCommand({ TransactItems: transactItems }));
      return;
    }

    // When > 100 operations are needed, delete all stale items first so no old items
    // can linger, then write new items in 25-item DynamoDB BatchWrite chunks.
    const deleteRequests = staleDeleteKeys.map((Key) => ({ DeleteRequest: { Key } }));
    for (let i = 0; i < deleteRequests.length; i += 25) {
      await docClient.send(
        new BatchWriteCommand({
          RequestItems: { [tableName]: deleteRequests.slice(i, i + 25) }
        })
      );
    }

    const putRequests = putItems.map((Item) => ({ PutRequest: { Item } }));
    for (let i = 0; i < putRequests.length; i += 25) {
      await docClient.send(
        new BatchWriteCommand({
          RequestItems: { [tableName]: putRequests.slice(i, i + 25) }
        })
      );
    }
  }

  return {
    /**
     * Atomically creates an event and reserves its unique inviteCode via a sparse
     * sentinel lock item (`INVITE#<code>`) inside SecretSantaEvents.
     */
    async createEvent(eventRecord) {
      if (!eventRecord || !eventRecord.eventId) {
        throw new Error('eventRecord.eventId is required.');
      }

      const now = eventRecord.createdAt || new Date().toISOString();
      const item = {
        ...eventRecord,
        [keys.eventsPk]: eventRecord.eventId,
        participantCount:
          eventRecord.participantCount !== undefined ? Number(eventRecord.participantCount) : 0,
        createdAt: now,
        updatedAt: eventRecord.updatedAt || now
      };

      if (TransactWriteCommand && item.inviteCode) {
        const inviteLockItem = {
          [keys.eventsPk]: `INVITE#${String(item.inviteCode).trim().toUpperCase()}`,
          targetEventId: item.eventId,
          createdAt: now
        };

        try {
          await docClient.send(
            new TransactWriteCommand({
              TransactItems: [
                {
                  Put: {
                    TableName: tables.events,
                    Item: item,
                    ConditionExpression: `attribute_not_exists(${keys.eventsPk})`
                  }
                },
                {
                  Put: {
                    TableName: tables.events,
                    Item: inviteLockItem,
                    ConditionExpression: `attribute_not_exists(${keys.eventsPk})`
                  }
                }
              ]
            })
          );
          return item;
        } catch (err) {
          if (err && err.name === 'TransactionCanceledException') {
            const reasons = err.CancellationReasons || [];
            if (reasons[1] && reasons[1].Code === 'ConditionalCheckFailed') {
              const dupErr = new Error(`Invite code "${item.inviteCode}" is already in use.`);
              dupErr.name = 'DuplicateInviteCodeError';
              dupErr.statusCode = 409;
              throw dupErr;
            }
            const existsErr = new Error(`Event "${item.eventId}" already exists.`);
            existsErr.name = 'ConditionalCheckFailedException';
            existsErr.statusCode = 409;
            throw existsErr;
          }
          throw err;
        }
      }

      await docClient.send(
        new PutCommand({
          TableName: tables.events,
          Item: item,
          ConditionExpression: `attribute_not_exists(${keys.eventsPk})`
        })
      );
      return item;
    },

    async getEventById(eventId) {
      if (!eventId || String(eventId).startsWith('INVITE#')) {
        return null;
      }
      const res = await docClient.send(
        new GetCommand({
          TableName: tables.events,
          Key: { [keys.eventsPk]: eventId }
        })
      );
      return res.Item || null;
    },

    async getEventByInviteCode(inviteCode) {
      const normalized = String(inviteCode || '').trim().toUpperCase();
      if (!normalized) return null;

      const res = await docClient.send(
        new QueryCommand({
          TableName: tables.events,
          IndexName: keys.eventsInviteIndex,
          KeyConditionExpression: 'inviteCode = :code',
          ExpressionAttributeValues: { ':code': normalized },
          Limit: 1
        })
      );
      return (res.Items && res.Items[0]) || null;
    },

    async updateEventStatus(eventId, status, extra = {}) {
      const names = { '#status': 'status' };
      const values = { ':status': status, ':updatedAt': new Date().toISOString() };
      const sets = ['#status = :status', 'updatedAt = :updatedAt'];

      Object.entries(extra).forEach(([k, v], idx) => {
        const attrAlias = `#attr${idx}`;
        const valAlias = `:val${idx}`;
        names[attrAlias] = k;
        values[valAlias] = v;
        sets.push(`${attrAlias} = ${valAlias}`);
      });

      const res = await docClient.send(
        new UpdateCommand({
          TableName: tables.events,
          Key: { [keys.eventsPk]: eventId },
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: `attribute_exists(${keys.eventsPk})`,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW'
        })
      );
      return res.Attributes || null;
    },

    /**
     * Atomically registers a participant (HOST or PARTICIPANT) while preventing
     * duplicate active membership, allowing a DROPPED participant to rejoin, and
     * enforcing event status === 'OPEN' and participantCount < maxParticipants.
     */
    async addParticipant(participantRecord) {
      const now = participantRecord.joinedAt || new Date().toISOString();
      const item = {
        ...participantRecord,
        [keys.participantsPk]: participantRecord.eventId,
        [keys.participantsSk]: participantRecord.userId,
        status: participantRecord.status || 'ACTIVE',
        joinedAt: now,
        updatedAt: now
      };

      if (TransactWriteCommand) {
        try {
          await docClient.send(
            new TransactWriteCommand({
              TransactItems: [
                {
                  Put: {
                    TableName: tables.participants,
                    Item: item,
                    ConditionExpression: `attribute_not_exists(${keys.participantsSk}) OR #status = :dropped`,
                    ExpressionAttributeNames: { '#status': 'status' },
                    ExpressionAttributeValues: { ':dropped': 'DROPPED' }
                  }
                },
                {
                  Update: {
                    TableName: tables.events,
                    Key: { [keys.eventsPk]: participantRecord.eventId },
                    UpdateExpression:
                      'SET participantCount = if_not_exists(participantCount, :zero) + :one, updatedAt = :now',
                    ConditionExpression: `attribute_exists(${keys.eventsPk}) AND #status = :open AND (attribute_not_exists(maxParticipants) OR attribute_not_exists(participantCount) OR participantCount < maxParticipants)`,
                    ExpressionAttributeNames: { '#status': 'status' },
                    ExpressionAttributeValues: {
                      ':zero': 0,
                      ':one': 1,
                      ':open': 'OPEN',
                      ':now': now
                    }
                  }
                }
              ]
            })
          );
          return item;
        } catch (err) {
          if (err && err.name === 'TransactionCanceledException') {
            const reasons = err.CancellationReasons || [];
            if (reasons[0] && reasons[0].Code === 'ConditionalCheckFailed') {
              const dupErr = new Error('Participant is already an active member of this event.');
              dupErr.name = 'AlreadyJoinedError';
              dupErr.statusCode = 409;
              throw dupErr;
            }
            if (reasons[1] && reasons[1].Code === 'ConditionalCheckFailed') {
              const capErr = new Error(
                'Event is missing, closed for joining, or has reached maximum participant capacity.'
              );
              capErr.name = 'EventCapacityOrStatusError';
              capErr.statusCode = 409;
              throw capErr;
            }
          }
          throw err;
        }
      }

      await docClient.send(
        new PutCommand({
          TableName: tables.participants,
          Item: item,
          ConditionExpression: `attribute_not_exists(${keys.participantsSk}) OR #status = :dropped`,
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':dropped': 'DROPPED' }
        })
      );
      return item;
    },

    async getParticipant(eventId, userId) {
      const res = await docClient.send(
        new GetCommand({
          TableName: tables.participants,
          Key: {
            [keys.participantsPk]: eventId,
            [keys.participantsSk]: userId
          }
        })
      );
      return res.Item || null;
    },

    async listEventParticipants(eventId) {
      const res = await docClient.send(
        new QueryCommand({
          TableName: tables.participants,
          KeyConditionExpression: `${keys.participantsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );
      return res.Items || [];
    },

    async listUserMemberships(userId) {
      const res = await docClient.send(
        new QueryCommand({
          TableName: tables.participants,
          IndexName: keys.participantsByUserIndex,
          KeyConditionExpression: `${keys.participantsSk} = :uid`,
          ExpressionAttributeValues: { ':uid': userId }
        })
      );
      return res.Items || [];
    },

    /**
     * Atomically marks an active participant as DROPPED and decrements the event's
     * participantCount in SecretSantaEvents.
     */
    async markParticipantDropped(eventId, userId, reason = '') {
      const ts = new Date().toISOString();

      if (TransactWriteCommand) {
        await docClient.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Update: {
                  TableName: tables.participants,
                  Key: {
                    [keys.participantsPk]: eventId,
                    [keys.participantsSk]: userId
                  },
                  UpdateExpression:
                    'SET #status = :dropped, droppedAt = :ts, dropReason = :reason, updatedAt = :ts',
                  ConditionExpression: `attribute_exists(${keys.participantsPk}) AND attribute_exists(${keys.participantsSk}) AND #status <> :dropped`,
                  ExpressionAttributeNames: { '#status': 'status' },
                  ExpressionAttributeValues: {
                    ':dropped': 'DROPPED',
                    ':ts': ts,
                    ':reason': reason
                  }
                }
              },
              {
                Update: {
                  TableName: tables.events,
                  Key: { [keys.eventsPk]: eventId },
                  UpdateExpression:
                    'SET participantCount = if_not_exists(participantCount, :one) - :one, updatedAt = :ts',
                  ConditionExpression: `attribute_exists(${keys.eventsPk}) AND (attribute_not_exists(participantCount) OR participantCount > :zero)`,
                  ExpressionAttributeValues: {
                    ':one': 1,
                    ':zero': 0,
                    ':ts': ts
                  }
                }
              }
            ]
          })
        );
        return this.getParticipant(eventId, userId);
      }

      const res = await docClient.send(
        new UpdateCommand({
          TableName: tables.participants,
          Key: {
            [keys.participantsPk]: eventId,
            [keys.participantsSk]: userId
          },
          UpdateExpression: 'SET #status = :dropped, droppedAt = :ts, dropReason = :reason',
          ConditionExpression: `attribute_exists(${keys.participantsSk}) AND #status <> :dropped`,
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':dropped': 'DROPPED',
            ':ts': ts,
            ':reason': reason
          },
          ReturnValues: 'ALL_NEW'
        })
      );
      return res.Attributes || null;
    },

    async saveWishlist(eventId, userId, items = [], preferences) {
      const pkVal = `${eventId}#${userId}`;

      const existing = await docClient.send(
        new QueryCommand({
          TableName: tables.wishlists,
          KeyConditionExpression: `${keys.wishlistsPk} = :pk`,
          ExpressionAttributeValues: { ':pk': pkVal }
        })
      );

      const deleteKeys = (existing.Items || []).map((row) => ({
        [keys.wishlistsPk]: row[keys.wishlistsPk],
        [keys.wishlistsSk]: row[keys.wishlistsSk]
      }));

      const now = new Date().toISOString();
      const putItems = items.map((item, index) => {
        const giftId = item.giftId || `gift-${Date.now()}-${index}`;
        return {
          ...item,
          [keys.wishlistsPk]: pkVal,
          [keys.wishlistsSk]: giftId,
          eventId,
          userId,
          giftId,
          updatedAt: now
        };
      });

      if (preferences) {
        putItems.push({
          [keys.wishlistsPk]: pkVal,
          [keys.wishlistsSk]: '__PREFERENCES__',
          eventId,
          userId,
          preferences,
          updatedAt: now
        });
      }

      await executeBatchOrTransaction(tables.wishlists, deleteKeys, putItems, [
        keys.wishlistsPk,
        keys.wishlistsSk
      ]);

      return { eventId, userId, items, preferences: preferences || {} };
    },

    async getWishlist(eventId, userId) {
      const pkVal = `${eventId}#${userId}`;
      const res = await docClient.send(
        new QueryCommand({
          TableName: tables.wishlists,
          KeyConditionExpression: `${keys.wishlistsPk} = :pk`,
          ExpressionAttributeValues: { ':pk': pkVal }
        })
      );

      const rows = res.Items || [];
      let preferences = {};
      const items = [];

      for (const row of rows) {
        if (row[keys.wishlistsSk] === '__PREFERENCES__') {
          preferences = row.preferences || {};
        } else {
          items.push({
            giftId: row.giftId,
            name: row.name,
            description: row.description,
            category: row.category,
            estimatedPrice: row.estimatedPrice,
            productLink: row.productLink || '',
            updatedAt: row.updatedAt
          });
        }
      }

      return { eventId, userId, items, preferences };
    },

    async saveRestrictions(eventId, restrictions = []) {
      const deduped = [];
      const seenPairs = new Set();

      for (const r of restrictions) {
        if (!r || !r.giverId || !r.excludedRecipientId) {
          throw new Error('Each restriction requires giverId and excludedRecipientId.');
        }
        if (r.giverId === r.excludedRecipientId) {
          const err = new Error('A participant cannot have a restriction excluding themselves.');
          err.name = 'InvalidRestrictionError';
          err.statusCode = 400;
          throw err;
        }
        const pairKey = `${r.giverId}#${r.excludedRecipientId}`;
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          deduped.push({ giverId: r.giverId, excludedRecipientId: r.excludedRecipientId });
        }
      }

      const existing = await docClient.send(
        new QueryCommand({
          TableName: tables.restrictions,
          KeyConditionExpression: `${keys.restrictionsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );

      const deleteKeys = (existing.Items || []).map((row) => ({
        [keys.restrictionsPk]: row[keys.restrictionsPk],
        [keys.restrictionsSk]: row[keys.restrictionsSk]
      }));

      const now = new Date().toISOString();
      const putItems = deduped.map((r) => ({
        [keys.restrictionsPk]: eventId,
        [keys.restrictionsSk]: `${r.giverId}#${r.excludedRecipientId}`,
        eventId,
        giverId: r.giverId,
        excludedRecipientId: r.excludedRecipientId,
        createdAt: now
      }));

      await executeBatchOrTransaction(tables.restrictions, deleteKeys, putItems, [
        keys.restrictionsPk,
        keys.restrictionsSk
      ]);
      return deduped;
    },

    async listRestrictions(eventId) {
      const res = await docClient.send(
        new QueryCommand({
          TableName: tables.restrictions,
          KeyConditionExpression: `${keys.restrictionsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );
      return (res.Items || []).map((row) => ({
        giverId: row.giverId,
        excludedRecipientId: row.excludedRecipientId
      }));
    },

    /**
     * Validates assignment consistency against self-assignments, duplicates, and
     * event restrictions, then atomically replaces assignments for the event.
     */
    async replaceAssignments(eventId, assignments = []) {
      if (assignments.length > 0) {
        const restrictions = await this.listRestrictions(eventId);
        validateAssignmentConsistency(assignments, restrictions);
      }

      const existing = await docClient.send(
        new QueryCommand({
          TableName: tables.assignments,
          KeyConditionExpression: `${keys.assignmentsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );

      const deleteKeys = (existing.Items || []).map((row) => ({
        [keys.assignmentsPk]: row[keys.assignmentsPk],
        [keys.assignmentsSk]: row[keys.assignmentsSk]
      }));

      const now = new Date().toISOString();
      const putItems = assignments.map((a) => ({
        [keys.assignmentsPk]: eventId,
        [keys.assignmentsSk]: a.giverId,
        eventId,
        giverId: a.giverId,
        recipientId: a.recipientId,
        assignedAt: a.assignedAt || now
      }));

      await executeBatchOrTransaction(tables.assignments, deleteKeys, putItems, [
        keys.assignmentsPk,
        keys.assignmentsSk
      ]);
      return assignments.length;
    },

    /**
     * Strictly retrieves a single assignment by { eventId, giverId } via GetItem.
     * Never scans or queries across other participants.
     */
    async getAssignmentForGiver(eventId, giverId) {
      const res = await docClient.send(
        new GetCommand({
          TableName: tables.assignments,
          Key: {
            [keys.assignmentsPk]: eventId,
            [keys.assignmentsSk]: giverId
          }
        })
      );
      return res.Item || null;
    }
  };
}

module.exports = {
  createDatabaseRepository,
  validateAssignmentConsistency
};
