'use strict';

const { assertParticipant, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('GetParticipants', async (event) => {
    const caller = await authenticate(event);
    const rawEventId = event && event.pathParameters && event.pathParameters.eventId;
    const eventId = requireNonEmptyString(rawEventId, 'eventId', { min: 2, max: 100 });

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    if (!eventRecord) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    if (eventRecord.organizerId !== caller.sub) {
      const membership = await repo.getParticipant(eventId, caller.sub);
      assertParticipant(membership);
    }

    const participants = await repo.listEventParticipants(eventId);
    const sanitized = participants.map((p) => ({
      userId: p.userId,
      name: p.name,
      role: p.role,
      status: p.status,
      joinedAt: p.joinedAt
    }));

    return jsonResponse(200, {
      eventId,
      organizerId: eventRecord.organizerId,
      participants: sanitized
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
