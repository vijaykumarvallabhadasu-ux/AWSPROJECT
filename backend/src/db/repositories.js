'use strict';

const fs = require('fs');
const path = require('path');
const { getConfig, getEnv, requireConfiguredEnv } = require('../config/env');
const { getDynamoDocClient, getSdkCommands } = require('./dynamoClient');

/**
 * Resolves Member 4's database module from the sibling `database/src` directory
 * in local development, or from the SAM-packaged `./member4` copy in AWS Lambda.
 */
function loadMember4DatabaseModule() {
  const localRepoPath = path.resolve(
    __dirname,
    '../../../database/src/repositories/secretSantaRepository.js'
  );
  const localConfigPath = path.resolve(__dirname, '../../../database/src/config/tables.js');

  if (fs.existsSync(localRepoPath) && fs.existsSync(localConfigPath)) {
    return {
      ...require(localRepoPath),
      ...require(localConfigPath)
    };
  }

  return {
    ...require('./member4/repositories/secretSantaRepository'),
    ...require('./member4/config/tables')
  };
}

/**
 * Validates and builds the runtime DynamoDB table/index configuration from Lambda
 * environment variables (`AWS_REGION`, `*_TABLE_NAME`, `*_INDEX`).
 */
function resolveLiveDatabaseConfig() {
  const cfg = getConfig();
  return {
    awsRegion: requireConfiguredEnv('AWS_REGION'),
    dynamoEndpoint: getEnv('DYNAMODB_ENDPOINT', ''),
    tables: {
      events: requireConfiguredEnv('EVENTS_TABLE_NAME'),
      participants: requireConfiguredEnv('PARTICIPANTS_TABLE_NAME'),
      wishlists: requireConfiguredEnv('WISHLISTS_TABLE_NAME'),
      restrictions: requireConfiguredEnv('RESTRICTIONS_TABLE_NAME'),
      assignments: requireConfiguredEnv('ASSIGNMENTS_TABLE_NAME'),
      profiles: getEnv('PROFILES_TABLE_NAME', 'SecretSantaProfiles')
    },
    keys: {
      ...cfg.keys,
      eventsInviteIndex: requireConfiguredEnv('EVENTS_INVITE_INDEX'),
      participantsByUserIndex: requireConfiguredEnv('PARTICIPANTS_BY_USER_INDEX')
    }
  };
}

/**
 * Creates the DynamoDB repository layer backed by Member 4's
 * `createDatabaseRepository` (AWS SDK v3 DocumentClient + transactional safeguards).
 *
 * @param {{ docClient?: any, sdk?: any, config?: any }} [deps={}]
 */
function createDynamoRepository(deps = {}) {
  const { createDatabaseRepository, getTableConfig } = loadMember4DatabaseModule();
  const config =
    deps.config || (deps.docClient ? getTableConfig() : resolveLiveDatabaseConfig());
  const docClient = deps.docClient || getDynamoDocClient();
  const sdk = deps.sdk || getSdkCommands();

  return createDatabaseRepository({
    docClient,
    sdk,
    config
  });
}

module.exports = {
  createDynamoRepository,
  loadMember4DatabaseModule,
  resolveLiveDatabaseConfig
};
