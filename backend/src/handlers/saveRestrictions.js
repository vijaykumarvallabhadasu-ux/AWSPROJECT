'use strict';

const { assertOrganizer, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { validateSaveRestrictionsPayload } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('SaveRestrictions', async (event) => {
    const caller = await authenticate(event);
    const body = parseJsonBody(event);
    const { eventId, restrictions } = validateSaveRestrictionsPayload(body);

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    assertOrganizer(eventRecord, caller);

    const participants = await repo.listEventParticipants(eventId);
    const activeIds = new Set(
      participants.filter((p) => p.status !== 'DROPPED').map((p) => p.userId)
    );

    for (const r of restrictions) {
      if (!activeIds.has(r.giverId) || !activeIds.has(r.excludedRecipientId)) {
        throw createHttpError(
          400,
          'All restriction participant IDs must belong to active participants in this event.',
          'INVALID_RESTRICTION_PARTICIPANT'
        );
      }
    }

    await repo.saveRestrictions(eventId, restrictions);

    return jsonResponse(200, {
      message: 'Restrictions saved successfully.',
      eventId,
      restrictionCount: restrictions.length
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
