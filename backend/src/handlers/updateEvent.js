'use strict';

const { assertOrganizer, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString, validateUpdateEventPayload } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('UpdateEvent', async (event) => {
    const caller = await authenticate(event);
    const rawEventId = event && event.pathParameters && event.pathParameters.eventId;
    const eventId = requireNonEmptyString(rawEventId, 'eventId', { min: 2, max: 100 });
    const body = parseJsonBody(event);

    const repo = getRepo();
    const existingEvent = await repo.getEventById(eventId);
    assertOrganizer(existingEvent, caller);

    const participants = await repo.listEventParticipants(eventId);
    const activeParticipants = participants
      .filter((p) => p.status !== 'DROPPED')
      .map((p) => ({
        userId: p.userId,
        name: p.name,
        role: p.role,
        status: p.status,
        joinedAt: p.joinedAt
      }));

    const updates = validateUpdateEventPayload(body, existingEvent, activeParticipants.length);
    const updatedEvent = await repo.updateEvent(eventId, updates);
    if (!updatedEvent) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    return jsonResponse(200, {
      message: 'Event details updated successfully.',
      event: {
        ...updatedEvent,
        participantCount: activeParticipants.length,
        role: 'HOST',
        participants: activeParticipants
      }
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
