'use strict';

const { generateSecretSantaAssignments } = require('../algorithm/secretSantaMatcher');
const { assertOrganizer, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { validateEventActionPayload } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('GenerateAssignments', async (event) => {
    const caller = await authenticate(event);
    const body = parseJsonBody(event);
    const { eventId } = validateEventActionPayload(body);

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    assertOrganizer(eventRecord, caller);

    const participants = await repo.listEventParticipants(eventId);
    const activeIds = participants
      .filter((p) => p.status !== 'DROPPED')
      .map((p) => p.userId);

    if (activeIds.length < 2) {
      throw createHttpError(
        400,
        'At least 2 active participants are required to generate Secret Santa assignments.',
        'INSUFFICIENT_PARTICIPANTS'
      );
    }

    const restrictions = await repo.listRestrictions(eventId);
    const result = generateSecretSantaAssignments(activeIds, restrictions);

    if (!result.ok) {
      throw createHttpError(422, result.reason, 'NO_VALID_ASSIGNMENT');
    }

    const assignedAt = new Date().toISOString();
    const records = result.assignments.map((pair) => ({
      ...pair,
      assignedAt
    }));

    await repo.replaceAssignments(eventId, records);
    await repo.updateEventStatus(eventId, 'ASSIGNED', { lastAssignedAt: assignedAt });

    // Security: Do NOT return individual pairings in the response.
    return jsonResponse(200, {
      message: 'Secret Santa assignments generated successfully.',
      eventId,
      status: 'ASSIGNED',
      participantCount: records.length,
      generatedAt: assignedAt
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
