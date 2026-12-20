'use strict';

const crypto = require('crypto');
const { authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { validateCreateEventPayload } = require('../utils/validation');

function generateInviteCode() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('CreateEvent', async (event) => {
    const caller = await authenticate(event);
    const body = parseJsonBody(event);
    const payload = validateCreateEventPayload(body);

    const repo = getRepo();
    const now = new Date().toISOString();
    const eventId = `evt-${crypto.randomUUID()}`;
    const inviteCode = generateInviteCode();

    const eventRecord = {
      eventId,
      ...payload,
      organizerId: caller.sub,
      organizerName: caller.name,
      inviteCode,
      status: 'OPEN',
      createdAt: now,
      updatedAt: now
    };

    await repo.createEvent(eventRecord);
    await repo.addParticipant({
      eventId,
      userId: caller.sub,
      name: caller.name,
      email: caller.email,
      role: 'HOST',
      status: 'ACTIVE',
      joinedAt: now
    });

    return jsonResponse(201, {
      event: {
        ...eventRecord,
        participantCount: 1
      }
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
