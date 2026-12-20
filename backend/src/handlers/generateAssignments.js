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

    if (eventRecord.status !== 'OPEN') {
      throw createHttpError(
        409,
        'Secret Santa draw has already been completed for this event.',
        'DRAW_ALREADY_COMPLETED'
      );
    }

    const participants = await repo.listEventParticipants(eventId);
    const activeIds = participants
      .filter((p) => p.status !== 'DROPPED')
      .map((p) => p.userId);

    if (activeIds.length < 3) {
      throw createHttpError(
        400,
        'At least 3 participants are required to start the draw.',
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

    try {
      await repo.updateEventStatus(
        eventId,
        'DRAW_COMPLETED',
        { lastAssignedAt: assignedAt },
        { expectedStatus: 'OPEN' }
      );
    } catch (err) {
      if (err && (err.name === 'DrawAlreadyCompletedError' || err.statusCode === 409)) {
        throw createHttpError(
          409,
          'Secret Santa draw has already been completed for this event.',
          'DRAW_ALREADY_COMPLETED'
        );
      }
      throw err;
    }

    try {
      await repo.replaceAssignments(eventId, records);
    } catch (err) {
      await repo.updateEventStatus(eventId, 'OPEN').catch(() => null);
      throw err;
    }

    // Security: Do NOT return individual pairings in the response.
    return jsonResponse(200, {
      message: 'Secret Santa Draw Completed',
      eventId,
      status: 'DRAW_COMPLETED',
      participantCount: records.length,
      generatedAt: assignedAt
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
