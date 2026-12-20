'use strict';

/**
 * Local Express Testing Adapter for Secret Santa, Sorted.
 *
 * IMPORTANT:
 *   This file is ONLY a local testing adapter so you can run and test
 *   the real AWS Lambda handlers locally via curl, Postman, or test-requests.js.
 *   It does NOT replace the AWS Lambda implementation in src/handlers/*.js.
 */

const express = require('express');
const { CognitoJwtVerifier } = require('aws-jwt-verify');
const { extractUserFromClaims } = require('../src/auth/cognitoAuth');
const { getConfig, isPlaceholder } = require('../src/config/env');
const { createDynamoRepository } = require('../src/db/repositories');
const { createHttpError, jsonResponse } = require('../src/utils/http');
const { createLocalMockRepo } = require('./mockRepo');

const createEventMod = require('../src/handlers/createEvent');
const updateEventMod = require('../src/handlers/updateEvent');
const getEventsMod = require('../src/handlers/getEvents');
const getEventDetailsMod = require('../src/handlers/getEventDetails');
const joinEventMod = require('../src/handlers/joinEvent');
const getParticipantsMod = require('../src/handlers/getParticipants');
const saveWishlistMod = require('../src/handlers/saveWishlist');
const getWishlistMod = require('../src/handlers/getWishlist');
const updateWishlistItemMod = require('../src/handlers/updateWishlistItem');
const deleteWishlistItemMod = require('../src/handlers/deleteWishlistItem');
const saveRestrictionsMod = require('../src/handlers/saveRestrictions');
const getRestrictionsMod = require('../src/handlers/getRestrictions');
const generateAssignmentsMod = require('../src/handlers/generateAssignments');
const getMyAssignmentMod = require('../src/handlers/getMyAssignment');
const handleDropoutMod = require('../src/handlers/handleParticipantDropout');
const getProfileMod = require('../src/handlers/getProfile');
const updateProfileMod = require('../src/handlers/updateProfile');

const PORT = Number(process.env.PORT || 4500);
const HOST = process.env.HOST || '127.0.0.1';
const DEFAULT_LOCAL_COGNITO_USER_POOL_ID = 'eu-north-1_9uNLbPI4k';
const DEFAULT_LOCAL_COGNITO_APP_CLIENT_ID = '5pv9vtlh34k8ikmu0a2ht9om5e';

let cachedLocalJwtVerifier = null;

function getLocalCognitoVerifier() {
  if (cachedLocalJwtVerifier) return cachedLocalJwtVerifier;
  const { cognito } = getConfig();
  const userPoolId = isPlaceholder(cognito.userPoolId)
    ? DEFAULT_LOCAL_COGNITO_USER_POOL_ID
    : cognito.userPoolId;
  const clientId = isPlaceholder(cognito.appClientId)
    ? DEFAULT_LOCAL_COGNITO_APP_CLIENT_ID
    : cognito.appClientId;

  cachedLocalJwtVerifier = CognitoJwtVerifier.create({
    userPoolId,
    tokenUse: 'id',
    clientId
  });
  return cachedLocalJwtVerifier;
}

/**
 * Chooses DynamoDB Local / AWS DynamoDB if configured, otherwise uses the seeded local mock DB.
 */
function selectRepository() {
  const cfg = getConfig();
  const useDynamoLocal =
    Boolean(process.env.DYNAMODB_ENDPOINT) && !isPlaceholder(cfg.tables.events);

  if (useDynamoLocal) {
    console.log(`[LocalAdapter] Using DynamoDB at ${process.env.DYNAMODB_ENDPOINT}`);
    return { mode: 'dynamodb-local', repo: createDynamoRepository() };
  }

  console.log('[LocalAdapter] Using empty in-memory mock database (local testing mode).');
  return { mode: 'mock-db', repo: createLocalMockRepo() };
}

/**
 * Authenticates requests to the local Express testing adapter.
 * 1. Verifies real Amazon Cognito ID tokens (`Authorization: Bearer <jwt>`) using aws-jwt-verify.
 * 2. Allows local dev headers (`x-dev-user-sub` / `Bearer dev:<sub >`) ONLY when NODE_ENV !== 'production'
 *    and never as a substitute in production.
 */
function createLocalAuthenticator(options = {}) {
  const verifyTokenFn =
    typeof options.verifyTokenFn === 'function'
      ? options.verifyTokenFn
      : async (token) => getLocalCognitoVerifier().verify(token);

  return async function localAuthenticate(event) {
    if (process.env.NODE_ENV === 'production') {
      throw createHttpError(
        500,
        'Local development authentication adapter cannot be used in production.',
        'INVALID_ENVIRONMENT'
      );
    }

    const headers = (event && event.headers) || {};
    const authHeader = headers.authorization || headers.Authorization || '';

    if (authHeader.startsWith('Bearer ') && !authHeader.startsWith('Bearer dev:')) {
      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        throw createHttpError(401, 'Unauthorized: Empty bearer token.', 'UNAUTHORIZED');
      }

      try {
        const claims = await verifyTokenFn(token);
        return extractUserFromClaims(claims);
      } catch (err) {
        if (err && err.statusCode) throw err;
        throw createHttpError(
          401,
          'Unauthorized: Invalid or expired Cognito ID token.',
          'UNAUTHORIZED'
        );
      }
    }

    const allowDevHeaders =
      options.allowDevHeaders !== false && process.env.ALLOW_LOCAL_DEV_AUTH !== 'false';
    let sub = headers['x-dev-user-sub'] ? String(headers['x-dev-user-sub']).trim() : '';

    if (!sub && authHeader.startsWith('Bearer dev:')) {
      sub = authHeader.slice('Bearer dev:'.length).trim();
    }

    if (!allowDevHeaders || !sub) {
      throw createHttpError(
        401,
        'Unauthorized: Provide a valid Cognito ID token (or local x-dev-user-sub in dev mode).',
        'UNAUTHORIZED'
      );
    }

    return {
      sub,
      name: headers['x-dev-user-name'] ? String(headers['x-dev-user-name']) : sub,
      email: headers['x-dev-user-email']
        ? String(headers['x-dev-user-email'])
        : `${sub}@example.com`
    };
  };
}

/**
 * Converts an Express request into an API Gateway HTTP API v2 event and invokes
 * the real Lambda handler untouched.
 */
function adaptLambda(handlerFn) {
  return async (req, res, next) => {
    try {
      const apiGatewayEvent = {
        requestContext: {
          http: {
            method: req.method,
            path: req.path
          }
        },
        headers: req.headers,
        pathParameters: req.params || {},
        queryStringParameters: req.query || {},
        body: req.body && Object.keys(req.body).length > 0 ? JSON.stringify(req.body) : undefined
      };

      const lambdaResult = await handlerFn(apiGatewayEvent);
      res.status(lambdaResult.statusCode || 200);
      if (lambdaResult.headers) {
        Object.entries(lambdaResult.headers).forEach(([k, v]) => res.setHeader(k, v));
      }
      res.send(lambdaResult.body);
    } catch (err) {
      next(err);
    }
  };
}

function createLocalApp(options = {}) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('backend/local/server.js is a local development adapter and cannot run in production.');
  }

  const { mode, repo } = options.repo
    ? { mode: options.mode || 'custom', repo: options.repo }
    : selectRepository();
  const authenticate = options.authenticate || createLocalAuthenticator(options);
  const deps = { repo, authenticate };

  const app = express();

  // CORS for Postman / local frontend testing
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-dev-user-sub,x-dev-user-name,x-dev-user-email');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(express.json());

  // Local inspection route (not part of AWS API Gateway)
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      adapter: 'express-local-testing-adapter',
      databaseMode: mode
    });
  });

  // API Gateway routes mapped directly to the real AWS Lambda handlers
  app.post('/events', adaptLambda(createEventMod.createHandler(deps)));
  app.get('/events', adaptLambda(getEventsMod.createHandler(deps)));
  app.get('/events/:eventId', adaptLambda(getEventDetailsMod.createHandler(deps)));
  app.put('/events/:eventId', adaptLambda(updateEventMod.createHandler(deps)));
  app.post('/events/join', adaptLambda(joinEventMod.createHandler(deps)));
  app.get('/events/:eventId/participants', adaptLambda(getParticipantsMod.createHandler(deps)));
  app.post('/wishlist', adaptLambda(saveWishlistMod.createHandler(deps)));
  app.get('/wishlist/:eventId', adaptLambda(getWishlistMod.createHandler(deps)));
  app.put('/wishlist/:eventId/:giftId', adaptLambda(updateWishlistItemMod.createHandler(deps)));
  app.delete('/wishlist/:eventId/:giftId', adaptLambda(deleteWishlistItemMod.createHandler(deps)));
  app.get('/restrictions', adaptLambda(getRestrictionsMod.createHandler(deps)));
  app.post('/restrictions', adaptLambda(saveRestrictionsMod.createHandler(deps)));
  app.post('/assignments/generate', adaptLambda(generateAssignmentsMod.createHandler(deps)));
  app.get('/assignments/me', adaptLambda(getMyAssignmentMod.createHandler(deps)));
  app.post('/participants/dropout', adaptLambda(handleDropoutMod.createHandler(deps)));
  app.get('/profile', adaptLambda(getProfileMod.createHandler(deps)));
  app.put('/profile', adaptLambda(updateProfileMod.createHandler(deps)));

  // 404 for unknown routes
  app.use((req, res) => {
    const notFound = jsonResponse(404, {
      error: 'ROUTE_NOT_FOUND',
      message: `No route matches ${req.method} ${req.originalUrl}`
    });
    res.status(404).set(notFound.headers).send(notFound.body);
  });

  // Malformed JSON / Express error handler
  app.use((err, _req, res, _next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      const badJson = jsonResponse(400, {
        error: 'INVALID_JSON',
        message: 'Malformed JSON in request body.'
      });
      return res.status(400).set(badJson.headers).send(badJson.body);
    }

    const internal = jsonResponse(500, {
      error: 'LOCAL_ADAPTER_ERROR',
      message: err && err.message ? err.message : 'Unexpected server error.'
    });
    return res.status(500).set(internal.headers).send(internal.body);
  });

  return app;
}

if (require.main === module) {
  const app = createLocalApp();
  const server = app.listen(PORT, HOST, () => {
    console.log(`Secret Santa, Sorted local test server running at http://${HOST}:${PORT}`);
    console.log(`Health & sample IDs: http://${HOST}:${PORT}/health`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Set $env:PORT=4501 (PowerShell) and retry.`);
      process.exit(1);
    }
    throw err;
  });
}

module.exports = { createLocalApp };
