'use strict';

const { getConfig, isPlaceholder } = require('../config/env');
const { createHttpError } = require('../utils/http');

let cachedVerifier = null;

/**
 * Lazily initializes aws-jwt-verify when Cognito environment variables are configured
 * and API Gateway has not already injected verified authorizer claims.
 */
function getJwtVerifier() {
  if (cachedVerifier) return cachedVerifier;

  const { cognito } = getConfig();
  if (isPlaceholder(cognito.userPoolId) || isPlaceholder(cognito.appClientId)) {
    return null;
  }

  // Lazy-require so unit tests without node_modules can mock authorizer claims cleanly.
  const { CognitoJwtVerifier } = require('aws-jwt-verify');
  cachedVerifier = CognitoJwtVerifier.create({
    userPoolId: cognito.userPoolId,
    tokenUse: 'id',
    clientId: cognito.appClientId
  });
  return cachedVerifier;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidOrEmailCandidate(value, sub) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return true;
  if (sub && trimmed === String(sub)) return true;
  if (UUID_RE.test(trimmed)) return true;
  if (trimmed.includes('@')) return true;
  return false;
}

function formatNameFromEmailLocalPart(email) {
  const raw = String(email || '').trim();
  const atIndex = raw.indexOf('@');
  if (atIndex <= 0) return '';
  const local = raw.slice(0, atIndex).replace(/[._-]+/g, ' ').trim();
  if (!local || UUID_RE.test(local)) return '';
  return local.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function extractUserFromClaims(claims) {
  if (!claims || !claims.sub) {
    throw createHttpError(401, 'Unauthorized: Missing verified user subject claim.', 'UNAUTHORIZED');
  }

  const sub = String(claims.sub);
  const email = claims.email ? String(claims.email) : '';
  const givenFamily = [claims.given_name, claims.family_name].filter(Boolean).join(' ').trim();
  const candidates = [
    claims.name,
    givenFamily,
    claims.preferred_username,
    claims['cognito:username']
  ];

  let resolvedName = '';
  for (const cand of candidates) {
    if (!isUuidOrEmailCandidate(cand, sub)) {
      resolvedName = String(cand).trim();
      break;
    }
  }

  if (!resolvedName && email) {
    resolvedName = formatNameFromEmailLocalPart(email);
  }

  return {
    sub,
    email,
    name: resolvedName || 'Secret Santa Participant'
  };
}

/**
 * Authenticates an incoming API Gateway Lambda request using:
 * 1. API Gateway HTTP API v2 / REST API v1 Cognito JWT Authorizer claims (preferred in AWS).
 * 2. Fallback Lambda-level Cognito JWT verification using aws-jwt-verify when configured.
 * 3. Explicit local-dev-only mock header (blocked unless NODE_ENV !== 'production' && ALLOW_LOCAL_DEV_AUTH=true).
 *
 * @param {object} event
 * @param {{ verifyTokenFn?: (token: string) => Promise<object> }} [options={}]
 * @returns {Promise<{ sub: string, email: string, name: string }>}
 */
async function authenticateRequest(event, options = {}) {
  const authorizer = event && event.requestContext && event.requestContext.authorizer;

  // API Gateway HTTP API v2 JWT Authorizer
  if (authorizer && authorizer.jwt && authorizer.jwt.claims) {
    return extractUserFromClaims(authorizer.jwt.claims);
  }

  // API Gateway REST API v1 Cognito Authorizer
  if (authorizer && authorizer.claims) {
    return extractUserFromClaims(authorizer.claims);
  }

  const headers = (event && event.headers) || {};
  const authHeader = headers.authorization || headers.Authorization || '';

  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (!token) {
      throw createHttpError(401, 'Unauthorized: Empty bearer token.', 'UNAUTHORIZED');
    }

    const verifierFn =
      typeof options.verifyTokenFn === 'function'
        ? options.verifyTokenFn
        : async (jwt) => {
            const verifier = getJwtVerifier();
            if (!verifier) {
              throw createHttpError(
                500,
                'Cognito JWT verification is not configured (set COGNITO_USER_POOL_ID and COGNITO_APP_CLIENT_ID or use API Gateway Cognito Authorizer).',
                'MISSING_COGNITO_CONFIG'
              );
            }
            return verifier.verify(jwt);
          };

    try {
      const verifiedClaims = await verifierFn(token);
      return extractUserFromClaims(verifiedClaims);
    } catch (err) {
      if (err.statusCode) throw err;
      throw createHttpError(401, 'Unauthorized: Invalid or expired Cognito JWT token.', 'UNAUTHORIZED');
    }
  }

  // Local test-only hook (strictly disabled in AWS Lambda / production)
  const { allowLocalDevAuth } = getConfig();
  if (allowLocalDevAuth && headers['x-dev-user-sub']) {
    return {
      sub: String(headers['x-dev-user-sub']),
      email: headers['x-dev-user-email'] ? String(headers['x-dev-user-email']) : '',
      name: headers['x-dev-user-name'] ? String(headers['x-dev-user-name']) : 'Local Dev User'
    };
  }

  throw createHttpError(401, 'Unauthorized: Authentication token is required.', 'UNAUTHORIZED');
}

/**
 * Ensures the caller is the organizer of the event.
 * @param {object} eventRecord
 * @param {{ sub: string }} caller
 */
function assertOrganizer(eventRecord, caller) {
  if (!eventRecord) {
    throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
  }
  if (eventRecord.organizerId !== caller.sub) {
    throw createHttpError(
      403,
      'Forbidden: Only the event organizer can perform this action.',
      'FORBIDDEN'
    );
  }
}

/**
 * Ensures the caller is an active (or joined) participant of the event.
 * @param {object|null} participantRecord
 */
function assertParticipant(participantRecord) {
  if (!participantRecord || participantRecord.status === 'DROPPED') {
    throw createHttpError(
      403,
      'Forbidden: You are not an active participant in this event.',
      'FORBIDDEN'
    );
  }
}

module.exports = {
  assertOrganizer,
  assertParticipant,
  authenticateRequest,
  extractUserFromClaims
};
