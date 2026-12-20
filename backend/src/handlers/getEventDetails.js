'use strict';

const { assertParticipant, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('GetEventDetails', async (event) => {
    const caller = await authenticate(event);
    const rawEventId = event && event.pathParameters && event.pathParameters.eventId;
    const eventId = requireNonEmptyString(rawEventId, 'eventId', { min: 2, max: 100 });

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    if (!eventRecord) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    const membership = await repo.getParticipant(eventId, caller.sub);
    if (eventRecord.organizerId !== caller.sub) {
      assertParticipant(membership);
    }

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

    return jsonResponse(200, {
      event: {
        eventId: eventRecord.eventId,
        name: eventRecord.name,
        description: eventRecord.description,
        eventDate: eventRecord.eventDate,
        exchangeDate: eventRecord.exchangeDate,
        minBudget: eventRecord.minBudget,
        maxBudget: eventRecord.maxBudget,
        maxParticipants: eventRecord.maxParticipants,
        participantCount: activeParticipants.length,
        location: eventRecord.location,
        group: eventRecord.group || '',
        organizerId: eventRecord.organizerId,
        organizerName: eventRecord.organizerName,
        inviteCode: eventRecord.organizerId === caller.sub ? eventRecord.inviteCode : undefined,
        role:
          (membership && membership.role) ||
          (eventRecord.organizerId === caller.sub ? 'HOST' : 'PARTICIPANT'),
        status: eventRecord.status,
        participants: activeParticipants
      }
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
