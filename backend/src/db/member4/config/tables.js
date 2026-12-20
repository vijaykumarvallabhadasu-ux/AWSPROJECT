'use strict';

/**
 * Centralized DynamoDB table, key, and GSI configuration for Secret Santa, Sorted.
 * Defaults and environment variable names align 1:1 with Member 3's backend/src/config/env.js.
 */

function getEnv(key, fallback = '') {
  const val = process.env[key];
  if (val === undefined) return fallback;
  const trimmed = String(val).trim();
  if (!trimmed || (trimmed.startsWith('<') && trimmed.endsWith('>'))) {
    return fallback;
  }
  return trimmed;
}

/**
 * Returns resolved DynamoDB table names, primary keys, and GSI names.
 */
function getTableConfig() {
  return {
    awsRegion: getEnv('AWS_REGION', 'eu-north-1'),
    dynamoEndpoint: getEnv('DYNAMODB_ENDPOINT', ''),
    tables: {
      events: getEnv('EVENTS_TABLE_NAME', 'SecretSantaEvents'),
      participants: getEnv('PARTICIPANTS_TABLE_NAME', 'SecretSantaParticipants'),
      wishlists: getEnv('WISHLISTS_TABLE_NAME', 'SecretSantaWishlists'),
      restrictions: getEnv('RESTRICTIONS_TABLE_NAME', 'SecretSantaRestrictions'),
      assignments: getEnv('ASSIGNMENTS_TABLE_NAME', 'SecretSantaAssignments'),
      profiles: getEnv('PROFILES_TABLE_NAME', 'SecretSantaProfiles')
    },
    keys: {
      eventsPk: getEnv('EVENTS_PK', 'eventId'),
      eventsInviteIndex: getEnv('EVENTS_INVITE_INDEX', 'InviteCodeIndex'),
      participantsPk: getEnv('PARTICIPANTS_PK', 'eventId'),
      participantsSk: getEnv('PARTICIPANTS_SK', 'userId'),
      participantsByUserIndex: getEnv('PARTICIPANTS_BY_USER_INDEX', 'UserEventsIndex'),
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
  getEnv,
  getTableConfig
};
