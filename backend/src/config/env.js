'use strict';

/**
 * Centralized environment configuration for AWS Lambda handlers.
 * All DynamoDB table names, key attribute names, index names, and Cognito IDs
 * are read from environment variables coordinated with Member 2 and Member 4.
 */

function isPlaceholder(value) {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  return !trimmed || (trimmed.startsWith('<') && trimmed.endsWith('>'));
}

function getEnv(key, fallback = '') {
  const val = process.env[key];
  return val !== undefined ? String(val).trim() : fallback;
}

function requireConfiguredEnv(key) {
  const value = getEnv(key);
  if (isPlaceholder(value)) {
    const err = new Error(
      `Backend configuration missing or unconfigured environment variable: ${key}`
    );
    err.statusCode = 500;
    err.code = 'MISSING_ENV_CONFIG';
    throw err;
  }
  return value;
}

function getConfig() {
  return {
    nodeEnv: getEnv('NODE_ENV', 'production'),
    awsRegion: getEnv('AWS_REGION', '<AWS_REGION>'),
    allowedOrigin: getEnv('ALLOWED_ORIGIN', '*'),
    allowLocalDevAuth:
      getEnv('ALLOW_LOCAL_DEV_AUTH', 'false') === 'true' &&
      getEnv('NODE_ENV', 'production') !== 'production',
    cognito: {
      userPoolId: getEnv('COGNITO_USER_POOL_ID', '<MEMBER2_COGNITO_USER_POOL_ID>'),
      appClientId: getEnv('COGNITO_APP_CLIENT_ID', '<MEMBER2_COGNITO_APP_CLIENT_ID>')
    },
    tables: {
      events: getEnv('EVENTS_TABLE_NAME', '<MEMBER4_EVENTS_TABLE_NAME>'),
      participants: getEnv('PARTICIPANTS_TABLE_NAME', '<MEMBER4_PARTICIPANTS_TABLE_NAME>'),
      wishlists: getEnv('WISHLISTS_TABLE_NAME', '<MEMBER4_WISHLISTS_TABLE_NAME>'),
      restrictions: getEnv('RESTRICTIONS_TABLE_NAME', '<MEMBER4_RESTRICTIONS_TABLE_NAME>'),
      assignments: getEnv('ASSIGNMENTS_TABLE_NAME', '<MEMBER4_ASSIGNMENTS_TABLE_NAME>'),
      profiles: getEnv('PROFILES_TABLE_NAME', 'SecretSantaProfiles')
    },
    keys: {
      eventsPk: getEnv('EVENTS_PK', 'eventId'),
      eventsInviteIndex: getEnv('EVENTS_INVITE_INDEX', '<MEMBER4_EVENTS_INVITE_CODE_GSI_NAME>'),
      participantsPk: getEnv('PARTICIPANTS_PK', 'eventId'),
      participantsSk: getEnv('PARTICIPANTS_SK', 'userId'),
      participantsByUserIndex: getEnv(
        'PARTICIPANTS_BY_USER_INDEX',
        '<MEMBER4_PARTICIPANTS_BY_USER_GSI_NAME>'
      ),
      wishlistsPk: getEnv('WISHLISTS_PK', 'eventUserKey'),
      wishlistsSk: getEnv('WISHLISTS_SK', 'giftId'),
      restrictionsPk: getEnv('RESTRICTIONS_PK', 'eventId'),
      restrictionsSk: getEnv('RESTRICTIONS_SK', 'restrictionId'),
      assignmentsPk: getEnv('ASSIGNMENTS_PK', 'eventId'),
      assignmentsSk: getEnv('ASSIGNMENTS_SK', 'giverId'),
      profilesPk: getEnv('PROFILES_PK', 'userId')
    }
  };
}

module.exports = {
  getConfig,
  getEnv,
  isPlaceholder,
  requireConfiguredEnv
};
