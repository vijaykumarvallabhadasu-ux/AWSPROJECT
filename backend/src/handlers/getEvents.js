'use strict';

const { authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { jsonResponse, withHttpHandler } = require('../utils/http');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('GetEvents', async (event) => {
    const caller = await authenticate(event);
    const repo = getRepo();

    const memberships = await repo.listUserMemberships(caller.sub);
    const events = [];

    for (const membership of memberships) {
      if (membership.status === 'DROPPED') continue;
      const evt = await repo.getEventById(membership.eventId);
      if (!evt) continue;

      events.push({
        eventId: evt.eventId,
        name: evt.name,
        description: evt.description,
        eventDate: evt.eventDate,
        exchangeDate: evt.exchangeDate,
        minBudget: evt.minBudget,
        maxBudget: evt.maxBudget,
        maxParticipants: evt.maxParticipants,
        participantCount: evt.participantCount !== undefined ? Number(evt.participantCount) : 1,
        location: evt.location,
        group: evt.group || '',
        organizerId: evt.organizerId,
        organizerName: evt.organizerName,
        inviteCode: evt.organizerId === caller.sub ? evt.inviteCode : undefined,
        role: membership.role,
        status: evt.status,
        joinedAt: membership.joinedAt
      });
    }

    return jsonResponse(200, { events });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
