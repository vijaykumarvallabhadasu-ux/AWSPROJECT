'use strict';

const { getConfig, requireConfiguredEnv } = require('../config/env');
const { getDynamoDocClient, getSdkCommands, getTableName } = require('./dynamoClient');

/**
 * Creates the DynamoDB repository layer backed by AWS SDK v3.
 * Table names, primary key attributes, and GSI names are read from environment
 * variables coordinated with Member 4 so no schema assumptions are hardcoded.
 */
function createDynamoRepository(deps = {}) {
  const docClient = deps.docClient || getDynamoDocClient();
  const sdk = deps.sdk || getSdkCommands();
  const {
    GetCommand,
    PutCommand,
    QueryCommand,
    UpdateCommand,
    BatchWriteCommand
  } = sdk;

  const cfg = getConfig();
  const { keys } = cfg;

  return {
    async createEvent(eventRecord) {
      const TableName = getTableName('events');
      const item = {
        ...eventRecord,
        [keys.eventsPk]: eventRecord.eventId
      };
      await docClient.send(
        new PutCommand({
          TableName,
          Item: item,
          ConditionExpression: `attribute_not_exists(${keys.eventsPk})`
        })
      );
      return item;
    },

    async getEventById(eventId) {
      const TableName = getTableName('events');
      const res = await docClient.send(
        new GetCommand({
          TableName,
          Key: { [keys.eventsPk]: eventId }
        })
      );
      return res.Item || null;
    },

    async getEventByInviteCode(inviteCode) {
      const TableName = getTableName('events');
      const IndexName = requireConfiguredEnv('EVENTS_INVITE_INDEX');
      const res = await docClient.send(
        new QueryCommand({
          TableName,
          IndexName,
          KeyConditionExpression: 'inviteCode = :code',
          ExpressionAttributeValues: { ':code': inviteCode },
          Limit: 1
        })
      );
      return (res.Items && res.Items[0]) || null;
    },

    async updateEventStatus(eventId, status, extra = {}) {
      const TableName = getTableName('events');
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
          TableName,
          Key: { [keys.eventsPk]: eventId },
          UpdateExpression: `SET ${sets.join(', ')}`,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW'
        })
      );
      return res.Attributes || null;
    },

    async addParticipant(participantRecord) {
      const TableName = getTableName('participants');
      const item = {
        ...participantRecord,
        [keys.participantsPk]: participantRecord.eventId,
        [keys.participantsSk]: participantRecord.userId
      };
      await docClient.send(new PutCommand({ TableName, Item: item }));
      return item;
    },

    async getParticipant(eventId, userId) {
      const TableName = getTableName('participants');
      const res = await docClient.send(
        new GetCommand({
          TableName,
          Key: {
            [keys.participantsPk]: eventId,
            [keys.participantsSk]: userId
          }
        })
      );
      return res.Item || null;
    },

    async listEventParticipants(eventId) {
      const TableName = getTableName('participants');
      const res = await docClient.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: `${keys.participantsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );
      return res.Items || [];
    },

    async listUserMemberships(userId) {
      const TableName = getTableName('participants');
      const IndexName = requireConfiguredEnv('PARTICIPANTS_BY_USER_INDEX');
      const res = await docClient.send(
        new QueryCommand({
          TableName,
          IndexName,
          KeyConditionExpression: `${keys.participantsSk} = :uid`,
          ExpressionAttributeValues: { ':uid': userId }
        })
      );
      return res.Items || [];
    },

    async markParticipantDropped(eventId, userId, reason = '') {
      const TableName = getTableName('participants');
      const res = await docClient.send(
        new UpdateCommand({
          TableName,
          Key: {
            [keys.participantsPk]: eventId,
            [keys.participantsSk]: userId
          },
          UpdateExpression: 'SET #status = :dropped, droppedAt = :ts, dropReason = :reason',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':dropped': 'DROPPED',
            ':ts': new Date().toISOString(),
            ':reason': reason
          },
          ReturnValues: 'ALL_NEW'
        })
      );
      return res.Attributes || null;
    },

    async saveWishlist(eventId, userId, items, preferences) {
      const TableName = getTableName('wishlists');
      const pkVal = `${eventId}#${userId}`;

      const existing = await docClient.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: `${keys.wishlistsPk} = :pk`,
          ExpressionAttributeValues: { ':pk': pkVal }
        })
      );

      const deleteRequests = (existing.Items || []).map((row) => ({
        DeleteRequest: {
          Key: {
            [keys.wishlistsPk]: row[keys.wishlistsPk],
            [keys.wishlistsSk]: row[keys.wishlistsSk]
          }
        }
      }));

      const now = new Date().toISOString();
      const putRequests = items.map((item, index) => {
        const giftId = item.giftId || `gift-${Date.now()}-${index}`;
        return {
          PutRequest: {
            Item: {
              [keys.wishlistsPk]: pkVal,
              [keys.wishlistsSk]: giftId,
              eventId,
              userId,
              giftId,
              ...item,
              updatedAt: now
            }
          }
        };
      });

      if (preferences) {
        putRequests.push({
          PutRequest: {
            Item: {
              [keys.wishlistsPk]: pkVal,
              [keys.wishlistsSk]: '__PREFERENCES__',
              eventId,
              userId,
              preferences,
              updatedAt: now
            }
          }
        });
      }

      const allWrites = [...deleteRequests, ...putRequests];
      for (let i = 0; i < allWrites.length; i += 25) {
        await docClient.send(
          new BatchWriteCommand({
            RequestItems: { [TableName]: allWrites.slice(i, i + 25) }
          })
        );
      }

      return { eventId, userId, items, preferences: preferences || {} };
    },

    async getWishlist(eventId, userId) {
      const TableName = getTableName('wishlists');
      const pkVal = `${eventId}#${userId}`;
      const res = await docClient.send(
        new QueryCommand({
          TableName,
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

    async saveRestrictions(eventId, restrictions) {
      const TableName = getTableName('restrictions');
      const existing = await docClient.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: `${keys.restrictionsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );

      const deleteRequests = (existing.Items || []).map((row) => ({
        DeleteRequest: {
          Key: {
            [keys.restrictionsPk]: row[keys.restrictionsPk],
            [keys.restrictionsSk]: row[keys.restrictionsSk]
          }
        }
      }));

      const now = new Date().toISOString();
      const putRequests = restrictions.map((r, idx) => {
        const restrictionId = `${r.giverId}#${r.excludedRecipientId}#${idx}`;
        return {
          PutRequest: {
            Item: {
              [keys.restrictionsPk]: eventId,
              [keys.restrictionsSk]: restrictionId,
              eventId,
              giverId: r.giverId,
              excludedRecipientId: r.excludedRecipientId,
              createdAt: now
            }
          }
        };
      });

      const allWrites = [...deleteRequests, ...putRequests];
      for (let i = 0; i < allWrites.length; i += 25) {
        await docClient.send(
          new BatchWriteCommand({
            RequestItems: { [TableName]: allWrites.slice(i, i + 25) }
          })
        );
      }

      return restrictions;
    },

    async listRestrictions(eventId) {
      const TableName = getTableName('restrictions');
      const res = await docClient.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: `${keys.restrictionsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );
      return (res.Items || []).map((row) => ({
        giverId: row.giverId,
        excludedRecipientId: row.excludedRecipientId
      }));
    },

    async replaceAssignments(eventId, assignments) {
      const TableName = getTableName('assignments');
      const existing = await docClient.send(
        new QueryCommand({
          TableName,
          KeyConditionExpression: `${keys.assignmentsPk} = :eid`,
          ExpressionAttributeValues: { ':eid': eventId }
        })
      );

      const deleteRequests = (existing.Items || []).map((row) => ({
        DeleteRequest: {
          Key: {
            [keys.assignmentsPk]: row[keys.assignmentsPk],
            [keys.assignmentsSk]: row[keys.assignmentsSk]
          }
        }
      }));

      const putRequests = assignments.map((a) => ({
        PutRequest: {
          Item: {
            [keys.assignmentsPk]: eventId,
            [keys.assignmentsSk]: a.giverId,
            eventId,
            giverId: a.giverId,
            recipientId: a.recipientId,
            assignedAt: a.assignedAt
          }
        }
      }));

      const allWrites = [...deleteRequests, ...putRequests];
      for (let i = 0; i < allWrites.length; i += 25) {
        await docClient.send(
          new BatchWriteCommand({
            RequestItems: { [TableName]: allWrites.slice(i, i + 25) }
          })
        );
      }

      return assignments.length;
    },

    async getAssignmentForGiver(eventId, giverId) {
      const TableName = getTableName('assignments');
      const res = await docClient.send(
        new GetCommand({
          TableName,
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
  createDynamoRepository
};
