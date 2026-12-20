'use strict';

const { getTableConfig } = require('../src/config/tables');
const { createRawDynamoClient, requireAwsSdkPackage } = require('../src/clients/dynamoClient');

/**
 * Builds AWS DynamoDB CreateTableCommand input payloads for all 5 tables.
 * Uses PAY_PER_REQUEST billing mode for serverless Lambda workloads.
 */
function buildTableDefinitions(customConfig = null) {
  const { tables, keys } = customConfig || getTableConfig();

  return [
    {
      TableName: tables.events,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: keys.eventsPk, AttributeType: 'S' },
        { AttributeName: 'inviteCode', AttributeType: 'S' }
      ],
      KeySchema: [{ AttributeName: keys.eventsPk, KeyType: 'HASH' }],
      GlobalSecondaryIndexes: [
        {
          IndexName: keys.eventsInviteIndex,
          KeySchema: [{ AttributeName: 'inviteCode', KeyType: 'HASH' }],
          Projection: { ProjectionType: 'ALL' }
        }
      ]
    },
    {
      TableName: tables.participants,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: keys.participantsPk, AttributeType: 'S' },
        { AttributeName: keys.participantsSk, AttributeType: 'S' }
      ],
      KeySchema: [
        { AttributeName: keys.participantsPk, KeyType: 'HASH' },
        { AttributeName: keys.participantsSk, KeyType: 'RANGE' }
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: keys.participantsByUserIndex,
          KeySchema: [
            { AttributeName: keys.participantsSk, KeyType: 'HASH' },
            { AttributeName: keys.participantsPk, KeyType: 'RANGE' }
          ],
          Projection: { ProjectionType: 'ALL' }
        }
      ]
    },
    {
      TableName: tables.wishlists,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: keys.wishlistsPk, AttributeType: 'S' },
        { AttributeName: keys.wishlistsSk, AttributeType: 'S' }
      ],
      KeySchema: [
        { AttributeName: keys.wishlistsPk, KeyType: 'HASH' },
        { AttributeName: keys.wishlistsSk, KeyType: 'RANGE' }
      ]
    },
    {
      TableName: tables.restrictions,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: keys.restrictionsPk, AttributeType: 'S' },
        { AttributeName: keys.restrictionsSk, AttributeType: 'S' }
      ],
      KeySchema: [
        { AttributeName: keys.restrictionsPk, KeyType: 'HASH' },
        { AttributeName: keys.restrictionsSk, KeyType: 'RANGE' }
      ]
    },
    {
      TableName: tables.assignments,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: keys.assignmentsPk, AttributeType: 'S' },
        { AttributeName: keys.assignmentsSk, AttributeType: 'S' }
      ],
      KeySchema: [
        { AttributeName: keys.assignmentsPk, KeyType: 'HASH' },
        { AttributeName: keys.assignmentsSk, KeyType: 'RANGE' }
      ]
    },
    {
      TableName: tables.profiles,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: keys.profilesPk, AttributeType: 'S' }],
      KeySchema: [{ AttributeName: keys.profilesPk, KeyType: 'HASH' }]
    }
  ];
}

async function createAllTables() {
  const { CreateTableCommand, DescribeTableCommand } = requireAwsSdkPackage('@aws-sdk/client-dynamodb');
  const client = createRawDynamoClient();
  const definitions = buildTableDefinitions();

  for (const def of definitions) {
    try {
      await client.send(new DescribeTableCommand({ TableName: def.TableName }));
      console.log(`Table already exists: ${def.TableName}`);
    } catch (err) {
      if (err.name !== 'ResourceNotFoundException') {
        throw err;
      }
      await client.send(new CreateTableCommand(def));
      console.log(`Created table: ${def.TableName}`);
    }
  }
}

if (require.main === module) {
  createAllTables().catch((err) => {
    console.error('Failed to create DynamoDB tables:', err.message);
    process.exitCode = 1;
  });
}

module.exports = {
  buildTableDefinitions,
  createAllTables
};
