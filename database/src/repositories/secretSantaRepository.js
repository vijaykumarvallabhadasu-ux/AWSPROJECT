'use strict';

const crypto = require('crypto');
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
    DeleteCommand,
    BatchWriteCommand,
    TransactWriteCommand
  } = sdk;

  const BATCH_WRITE_CHUNK_SIZE = 25;
  const batchWriteMaxAttempts = Math.max(1, Number(deps.batchWriteMaxAttempts || 5));
  const batchWriteBaseDelayMs =
    deps.batchWriteBaseDelayMs !== undefined ? Number(deps.batchWriteBaseDelayMs) : 25;

  function buildKeySignature(keyObj) {
    return Object.keys(keyObj)
      .sort()
      .map((k) => `${k}=${String(keyObj[k])}`)
      .join('|');
  }

  function delay(ms) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function extractRemainingRequests(unprocessedItems) {
    const remaining = {};
    let remainingCount = 0;

    if (!unprocessedItems || typeof unprocessedItems !== 'object') {
      return { remaining, remainingCount };
    }

    for (const [tbl, reqs] of Object.entries(unprocessedItems)) {
      if (Array.isArray(reqs) && reqs.length > 0) {
        remaining[tbl] = reqs;
        remainingCount += reqs.length;
      }
    }

    return { remaining, remainingCount };
  }

  async function sendBatchWriteWithRetry(tableName, requests) {
    if (!requests || requests.length === 0) return;

    if (!BatchWriteCommand) {
      const configErr = new Error(
        'DynamoDB BatchWriteCommand is required for replacements exceeding 100 operations.'
      );
      configErr.name = 'MissingBatchWriteSupportError';
      configErr.statusCode = 500;
      throw configErr;
    }

    for (let i = 0; i < requests.length; i += BATCH_WRITE_CHUNK_SIZE) {
      let pendingItems = { [tableName]: requests.slice(i, i + BATCH_WRITE_CHUNK_SIZE) };
      let remainingCount = pendingItems[tableName].length;

      for (let attempt = 1; attempt <= batchWriteMaxAttempts; attempt += 1) {
        const res = await docClient.send(
          new BatchWriteCommand({ RequestItems: pendingItems })
        );
        const next = extractRemainingRequests(res && res.UnprocessedItems);
        remainingCount = next.remainingCount;

        if (remainingCount === 0) {
          pendingItems = null;
          break;
        }

        pendingItems = next.remaining;
        if (attempt < batchWriteMaxAttempts) {
          await delay(batchWriteBaseDelayMs * Math.pow(2, attempt - 1));
        }
      }

      if (pendingItems !== null && remainingCount > 0) {
        const err = new Error(
          `DynamoDB BatchWrite left ${remainingCount} unprocessed item(s) on table "${tableName}" after ${batchWriteMaxAttempts} attempt(s).`
        );
        err.name = 'BatchWriteUnprocessedItemsError';
        err.statusCode = 500;
        err.unprocessedItems = pendingItems;
        throw err;
      }
    }
  }

  /**
   * Atomically replaces items using TransactWriteCommand when total operations <= 100.
   *
   * Limitation (> 100 operations): DynamoDB TransactWrite is capped at 100 items and
   * BatchWriteItem is non-transactional, so replacements exceeding 100 operations cannot
   * be fully atomic. Stale deletes are processed before new puts in 25-request chunks
   * with UnprocessedItems retry handling.
   */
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
    await sendBatchWriteWithRetry(tableName, deleteRequests);

    const putRequests = putItems.map((Item) => ({ PutRequest: { Item } }));
    await sendBatchWriteWithRetry(tableName, putRequests);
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

    async updateEventStatus(eventId, status, extra = {}, options = {}) {
      const names = { '#status': 'status' };
      const values = { ':status': status, ':updatedAt': new Date().toISOString() };
      const sets = ['#status = :status', 'updatedAt = :updatedAt'];
      let conditionExpression = `attribute_exists(${keys.eventsPk})`;

      if (options && options.expectedStatus) {
        values[':expectedStatus'] = options.expectedStatus;
        conditionExpression = `${conditionExpression} AND #status = :expectedStatus`;
      }

      Object.entries(extra).forEach(([k, v], idx) => {
        const attrAlias = `#attr${idx}`;
        const valAlias = `:val${idx}`;
        names[attrAlias] = k;
        values[valAlias] = v;
        sets.push(`${attrAlias} = ${valAlias}`);
      });

      try {
        const res = await docClient.send(
          new UpdateCommand({
            TableName: tables.events,
            Key: { [keys.eventsPk]: eventId },
            UpdateExpression: `SET ${sets.join(', ')}`,
            ConditionExpression: conditionExpression,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
            ReturnValues: 'ALL_NEW'
          })
        );
        return res.Attributes || null;
      } catch (err) {
        if (err && err.name === 'ConditionalCheckFailedException' && options && options.expectedStatus) {
          const conflictErr = new Error('Secret Santa draw has already been completed for this event.');
          conflictErr.name = 'DrawAlreadyCompletedError';
          conflictErr.statusCode = 409;
          throw conflictErr;
        }
        throw err;
      }
    },

    /**
     * Updates allowed mutable fields on an existing event without overwriting identity,
     * organizer ownership, inviteCode, status, or relationships.
     */
    async updateEvent(eventId, updates = {}) {
      if (!eventId || String(eventId).startsWith('INVITE#')) {
        return null;
      }

      const ALLOWED_FIELDS = new Set([
        'name',
        'description',
        'eventDate',
        'exchangeDate',
        'minBudget',
        'maxBudget',
        'maxParticipants',
        'location'
      ]);

      const names = {};
      const values = { ':updatedAt': new Date().toISOString() };
      const sets = ['updatedAt = :updatedAt'];
      let idx = 0;

      Object.entries(updates).forEach(([field, val]) => {
        if (!ALLOWED_FIELDS.has(field) || val === undefined) return;
        const nameAlias = `#f${idx}`;
        const valAlias = `:v${idx}`;
        names[nameAlias] = field;
        values[valAlias] = val;
        sets.push(`${nameAlias} = ${valAlias}`);
        idx += 1;
      });

      const res = await docClient.send(
        new UpdateCommand({
          TableName: tables.events,
          Key: { [keys.eventsPk]: eventId },
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: `attribute_exists(${keys.eventsPk})`,
          ExpressionAttributeNames: Object.keys(names).length > 0 ? names : undefined,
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

      if (!TransactWriteCommand) {
        const configErr = new Error(
          'DynamoDB TransactWriteCommand is required to atomically register participants and enforce event capacity.'
        );
        configErr.name = 'MissingTransactionSupportError';
        configErr.statusCode = 500;
        throw configErr;
      }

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
                  ConditionExpression: `attribute_exists(${keys.eventsPk}) AND #status = :open AND (attribute_not_exists(maxParticipants) OR participantCount < maxParticipants)`,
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
      const itemRecords = items.map((item, index) => {
        const giftId = item.giftId || `gift-${crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${index}`}`;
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

      let effectivePreferences = preferences;
      if (effectivePreferences === undefined) {
        const prefRow = (existing.Items || []).find(
          (row) => row[keys.wishlistsSk] === '__PREFERENCES__'
        );
        if (prefRow && prefRow.preferences) {
          effectivePreferences = prefRow.preferences;
        }
      }

      const putItems = [...itemRecords];
      if (effectivePreferences) {
        putItems.push({
          [keys.wishlistsPk]: pkVal,
          [keys.wishlistsSk]: '__PREFERENCES__',
          eventId,
          userId,
          preferences: effectivePreferences,
          updatedAt: now
        });
      }

      await executeBatchOrTransaction(tables.wishlists, deleteKeys, putItems, [
        keys.wishlistsPk,
        keys.wishlistsSk
      ]);

      const returnedItems = itemRecords.map((row) => ({
        giftId: row.giftId,
        name: row.name,
        description: row.description,
        category: row.category,
        estimatedPrice: row.estimatedPrice,
        productLink: row.productLink || '',
        updatedAt: row.updatedAt
      }));

      return { eventId, userId, items: returnedItems, preferences: effectivePreferences || {} };
    },

    /**
     * Updates a single wishlist gift item scoped strictly to (eventId, userId, giftId).
     */
    async updateWishlistItem(eventId, userId, giftId, updates) {
      if (!giftId || giftId === '__PREFERENCES__') {
        const err = new Error('A valid giftId is required to update a wishlist item.');
        err.name = 'InvalidGiftIdError';
        err.statusCode = 400;
        throw err;
      }

      const pkVal = `${eventId}#${userId}`;
      const now = new Date().toISOString();

      try {
        const res = await docClient.send(
          new UpdateCommand({
            TableName: tables.wishlists,
            Key: {
              [keys.wishlistsPk]: pkVal,
              [keys.wishlistsSk]: giftId
            },
            UpdateExpression:
              'SET #name = :name, description = :description, category = :category, estimatedPrice = :estimatedPrice, productLink = :productLink, updatedAt = :updatedAt',
            ConditionExpression: `attribute_exists(${keys.wishlistsPk}) AND attribute_exists(${keys.wishlistsSk})`,
            ExpressionAttributeNames: {
              '#name': 'name'
            },
            ExpressionAttributeValues: {
              ':name': updates.name,
              ':description': updates.description,
              ':category': updates.category,
              ':estimatedPrice': updates.estimatedPrice,
              ':productLink': updates.productLink || '',
              ':updatedAt': now
            },
            ReturnValues: 'ALL_NEW'
          })
        );

        const row = res.Attributes || {};
        return {
          giftId: row.giftId || giftId,
          name: row.name,
          description: row.description,
          category: row.category,
          estimatedPrice: row.estimatedPrice,
          productLink: row.productLink || '',
          updatedAt: row.updatedAt || now
        };
      } catch (err) {
        if (err && err.name === 'ConditionalCheckFailedException') {
          const notFound = new Error('Wishlist item not found for this event.');
          notFound.name = 'WishlistItemNotFoundError';
          notFound.statusCode = 404;
          throw notFound;
        }
        throw err;
      }
    },

    /**
     * Deletes a single wishlist gift item scoped strictly to (eventId, userId, giftId).
     */
    async deleteWishlistItem(eventId, userId, giftId) {
      if (!giftId || giftId === '__PREFERENCES__') {
        const err = new Error('A valid giftId is required to delete a wishlist item.');
        err.name = 'InvalidGiftIdError';
        err.statusCode = 400;
        throw err;
      }

      if (!DeleteCommand) {
        const configErr = new Error(
          'DynamoDB DeleteCommand is required to delete individual wishlist items.'
        );
        configErr.name = 'MissingDeleteSupportError';
        configErr.statusCode = 500;
        throw configErr;
      }

      const pkVal = `${eventId}#${userId}`;

      try {
        await docClient.send(
          new DeleteCommand({
            TableName: tables.wishlists,
            Key: {
              [keys.wishlistsPk]: pkVal,
              [keys.wishlistsSk]: giftId
            },
            ConditionExpression: `attribute_exists(${keys.wishlistsPk}) AND attribute_exists(${keys.wishlistsSk})`
          })
        );
        return { deleted: true, eventId, userId, giftId };
      } catch (err) {
        if (err && err.name === 'ConditionalCheckFailedException') {
          const notFound = new Error('Wishlist item not found for this event.');
          notFound.name = 'WishlistItemNotFoundError';
          notFound.statusCode = 404;
          throw notFound;
        }
        throw err;
      }
    },

    /**
     * Retrieves a user profile record keyed by authenticated Cognito subject.
     */
    async getUserProfile(userId) {
      if (!userId) return null;
      const res = await docClient.send(
        new GetCommand({
          TableName: tables.profiles,
          Key: {
            [keys.profilesPk]: userId
          }
        })
      );
      if (!res.Item) return null;
      const rawPrefs =
        res.Item.preferences && typeof res.Item.preferences === 'object' ? res.Item.preferences : {};
      return {
        ...res.Item,
        preferences: {
          favoriteColors: String(rawPrefs.favoriteColors || ''),
          hobbies: String(rawPrefs.hobbies || ''),
          giftStyle: String(rawPrefs.giftStyle || ''),
          avoidances: String(rawPrefs.avoidances || '')
        }
      };
    },

    /**
     * Creates or updates a user profile keyed strictly by authenticated Cognito subject.
     */
    async upsertUserProfile(userId, updates) {
      if (!userId) {
        throw new Error('userId is required to persist profile.');
      }

      const now = new Date().toISOString();
      const rawPrefs =
        updates.preferences && typeof updates.preferences === 'object' ? updates.preferences : {};
      const preferences = {
        favoriteColors: String(rawPrefs.favoriteColors || ''),
        hobbies: String(rawPrefs.hobbies || ''),
        giftStyle: String(rawPrefs.giftStyle || ''),
        avoidances: String(rawPrefs.avoidances || '')
      };

      const res = await docClient.send(
        new UpdateCommand({
          TableName: tables.profiles,
          Key: {
            [keys.profilesPk]: userId
          },
          UpdateExpression:
            'SET fullName = :fullName, phone = :phone, emailNotifications = :emailNotifications, privacyMode = :privacyMode, preferences = :preferences, createdAt = if_not_exists(createdAt, :now), updatedAt = :now',
          ExpressionAttributeValues: {
            ':fullName': updates.fullName,
            ':phone': updates.phone || '',
            ':emailNotifications': Boolean(updates.emailNotifications),
            ':privacyMode': Boolean(updates.privacyMode),
            ':preferences': preferences,
            ':now': now
          },
          ReturnValues: 'ALL_NEW'
        })
      );
      return res.Attributes || null;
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
