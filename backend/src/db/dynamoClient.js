'use strict';

const { getConfig, requireConfiguredEnv } = require('../config/env');

let cachedDocClient = null;

/**
 * Returns an AWS SDK v3 DynamoDBDocumentClient configured via Lambda IAM role
 * and AWS_REGION environment variable (no hardcoded AWS credentials).
 */
function getDynamoDocClient() {
  if (cachedDocClient) return cachedDocClient;

  const region = requireConfiguredEnv('AWS_REGION');
  const { getEnv } = require('../config/env');
  const customEndpoint = getEnv('DYNAMODB_ENDPOINT');
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');

  const clientConfig = { region };
  if (customEndpoint) {
    clientConfig.endpoint = customEndpoint;
  }

  const client = new DynamoDBClient(clientConfig);
  cachedDocClient = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true }
  });
  return cachedDocClient;
}

/**
 * Validates that a required DynamoDB table name has been configured via env vars.
 * @param {'events'|'participants'|'wishlists'|'restrictions'|'assignments'} tableKey
 * @returns {string}
 */
function getTableName(tableKey) {
  const envMap = {
    events: 'EVENTS_TABLE_NAME',
    participants: 'PARTICIPANTS_TABLE_NAME',
    wishlists: 'WISHLISTS_TABLE_NAME',
    restrictions: 'RESTRICTIONS_TABLE_NAME',
    assignments: 'ASSIGNMENTS_TABLE_NAME',
    profiles: 'PROFILES_TABLE_NAME'
  };
  return requireConfiguredEnv(envMap[tableKey]);
}

function getSdkCommands() {
  return require('@aws-sdk/lib-dynamodb');
}

module.exports = {
  getConfig,
  getDynamoDocClient,
  getSdkCommands,
  getTableName
};
