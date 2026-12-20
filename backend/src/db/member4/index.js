'use strict';

const { getTableConfig } = require('./config/tables');
const { createDynamoDocClient, createRawDynamoClient, getDynamoSdkCommands } = require('./clients/dynamoClient');
const { MOCK_SDK_COMMANDS, createMockDynamoClient } = require('./clients/mockDynamoClient');
const {
  createDatabaseRepository,
  validateAssignmentConsistency
} = require('./repositories/secretSantaRepository');

module.exports = {
  getTableConfig,
  createDynamoDocClient,
  createRawDynamoClient,
  getDynamoSdkCommands,
  MOCK_SDK_COMMANDS,
  createMockDynamoClient,
  createDatabaseRepository,
  validateAssignmentConsistency
};
