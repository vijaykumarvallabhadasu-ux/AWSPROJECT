'use strict';

const { generateSecretSantaAssignments } = require('../algorithm/secretSantaMatcher');
const { assertOrganizer, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { validateDropoutPayload } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('HandleParticipantDropout', async (event) => {
    const caller = await authenticate(event);
    const body = parseJsonBody(event);
    const { eventId, participantId, reason, regenerate } = validateDropoutPayload(body);

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    assertOrganizer(eventRecord, caller);

    const targetParticipant = await repo.getParticipant(eventId, participantId);
    if (!targetParticipant) {
      throw createHttpError(404, 'Participant not found in this event.', 'PARTICIPANT_NOT_FOUND');
    }
    if (targetParticipant.status === 'DROPPED') {
      throw createHttpError(409, 'Participant has already been marked as dropped.', 'ALREADY_DROPPED');
    }

    await repo.markParticipantDropped(eventId, participantId, reason);

    const allParticipants = await repo.listEventParticipants(eventId);
    const remainingIds = allParticipants
      .filter((p) => p.userId !== participantId && p.status !== 'DROPPED')
      .map((p) => p.userId);

    // If assignments were not generated yet, simply return updated participant count.
    const isDrawn = eventRecord.status === 'DRAW_COMPLETED' || eventRecord.status === 'ASSIGNED';
    if (!isDrawn) {
      return jsonResponse(200, {
        message: 'Participant marked as dropped.',
        eventId,
        droppedParticipantId: participantId,
        activeParticipantCount: remainingIds.length,
        regenerated: false
      });
    }

    // Clear stale pairings referencing the dropped participant.
    if (!regenerate) {
      await repo.replaceAssignments(eventId, []);
      await repo.updateEventStatus(eventId, 'OPEN');
      return jsonResponse(200, {
        message: 'Participant dropped and previous assignments cleared for manual redraw.',
        eventId,
        droppedParticipantId: participantId,
        activeParticipantCount: remainingIds.length,
        regenerated: false
      });
    }

    if (remainingIds.length < 2) {
      await repo.replaceAssignments(eventId, []);
      await repo.updateEventStatus(eventId, 'OPEN');
      throw createHttpError(
        422,
        'Participant dropped, but fewer than 2 active participants remain so assignments cannot be regenerated.',
        'NO_VALID_ASSIGNMENT'
      );
    }

    const restrictions = await repo.listRestrictions(eventId);
    const result = generateSecretSantaAssignments(remainingIds, restrictions);

    if (!result.ok) {
      await repo.replaceAssignments(eventId, []);
      await repo.updateEventStatus(eventId, 'OPEN');
      throw createHttpError(422, result.reason, 'NO_VALID_ASSIGNMENT');
    }

    const assignedAt = new Date().toISOString();
    const records = result.assignments.map((pair) => ({
      ...pair,
      assignedAt
    }));

    await repo.replaceAssignments(eventId, records);
    await repo.updateEventStatus(eventId, 'DRAW_COMPLETED', { lastAssignedAt: assignedAt });

    // Security: Do NOT return individual pairings in the response.
    return jsonResponse(200, {
      message: 'Participant dropped and valid assignments regenerated.',
      eventId,
      droppedParticipantId: participantId,
      activeParticipantCount: remainingIds.length,
      regenerated: true,
      generatedAt: assignedAt
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
