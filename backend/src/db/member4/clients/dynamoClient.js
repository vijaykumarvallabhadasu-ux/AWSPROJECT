'use strict';

const path = require('path');
const { getTableConfig } = require('../config/tables');

/**
 * Lazily resolves AWS SDK v3 packages from database/node_modules or sibling backend/node_modules.
 * @param {string} pkgName
 */
function requireAwsSdkPackage(pkgName) {
  try {
    return require(pkgName);
  } catch (err) {
    const backendNodeModules = path.resolve(__dirname, '../../../backend/node_modules', pkgName);
    return require(backendNodeModules);
  }
}

/**
 * Creates an AWS SDK v3 DynamoDBClient using Lambda/runtime IAM role credentials
 * (never hardcodes AWS access keys).
 * @param {{ region?: string, endpoint?: string }} [options={}]
 */
function createRawDynamoClient(options = {}) {
  const cfg = getTableConfig();
  const { DynamoDBClient } = requireAwsSdkPackage('@aws-sdk/client-dynamodb');

  const clientConfig = {
    region: options.region || cfg.awsRegion
  };

  const endpoint = options.endpoint !== undefined ? options.endpoint : cfg.dynamoEndpoint;
  if (endpoint) {
    clientConfig.endpoint = endpoint;
  }

  return new DynamoDBClient(clientConfig);
}

/**
 * Creates an AWS SDK v3 DynamoDBDocumentClient configured with removeUndefinedValues.
 * @param {{ region?: string, endpoint?: string }} [options={}]
 */
function createDynamoDocClient(options = {}) {
  const { DynamoDBDocumentClient } = requireAwsSdkPackage('@aws-sdk/lib-dynamodb');
  const rawClient = createRawDynamoClient(options);

  return DynamoDBDocumentClient.from(rawClient, {
    marshallOptions: {
      removeUndefinedValues: true
    }
  });
}

function getDynamoSdkCommands() {
  return requireAwsSdkPackage('@aws-sdk/lib-dynamodb');
}

module.exports = {
  createDynamoDocClient,
  createRawDynamoClient,
  getDynamoSdkCommands,
  requireAwsSdkPackage
};
