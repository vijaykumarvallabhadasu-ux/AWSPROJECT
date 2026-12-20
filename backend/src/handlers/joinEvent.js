'use strict';

const { authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { validateJoinEventPayload } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('JoinEvent', async (event) => {
    const caller = await authenticate(event);
    const body = parseJsonBody(event);
    const { inviteCode } = validateJoinEventPayload(body);

    const repo = getRepo();
    const eventRecord = await repo.getEventByInviteCode(inviteCode);
    if (!eventRecord) {
      throw createHttpError(404, 'No Secret Santa event found for that invite code.', 'EVENT_NOT_FOUND');
    }

    if (eventRecord.status !== 'OPEN') {
      throw createHttpError(
        409,
        'This event is no longer open for new participants because matching has already occurred or closed.',
        'EVENT_CLOSED'
      );
    }

    const existing = await repo.getParticipant(eventRecord.eventId, caller.sub);
    if (existing && existing.status === 'ACTIVE') {
      throw createHttpError(409, 'You have already joined this event.', 'ALREADY_JOINED');
    }

    const participants = await repo.listEventParticipants(eventRecord.eventId);
    const activeCount = participants.filter((p) => p.status !== 'DROPPED').length;
    if (activeCount >= Number(eventRecord.maxParticipants || 50)) {
      throw createHttpError(409, 'This event has reached its maximum participant limit.', 'EVENT_FULL');
    }

    const now = new Date().toISOString();
    await repo.addParticipant({
      eventId: eventRecord.eventId,
      userId: caller.sub,
      name: caller.name,
      email: caller.email,
      role: 'PARTICIPANT',
      status: 'ACTIVE',
      joinedAt: now
    });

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
        participantCount: activeCount + 1,
        location: eventRecord.location,
        group: eventRecord.group || '',
        organizerId: eventRecord.organizerId,
        organizerName: eventRecord.organizerName,
        role: 'PARTICIPANT',
        status: eventRecord.status,
        joinedAt: now
      }
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
