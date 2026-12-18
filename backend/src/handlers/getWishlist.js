'use strict';

const { assertParticipant, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('GetWishlist', async (event) => {
    const caller = await authenticate(event);
    const rawEventId = event && event.pathParameters && event.pathParameters.eventId;
    const eventId = requireNonEmptyString(rawEventId, 'eventId', { min: 2, max: 100 });

    const query = (event && event.queryStringParameters) || {};
    const targetUserId = query.targetUserId ? String(query.targetUserId).trim() : caller.sub;

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    if (!eventRecord) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    const membership = await repo.getParticipant(eventId, caller.sub);
    assertParticipant(membership);

    // Authorization: A user may view ONLY their own wishlist, or the wishlist of
    // the single recipient assigned to them by the Secret Santa draw.
    if (targetUserId !== caller.sub) {
      const myAssignment = await repo.getAssignmentForGiver(eventId, caller.sub);
      if (!myAssignment || myAssignment.recipientId !== targetUserId) {
        throw createHttpError(
          403,
          'Forbidden: You are only authorized to view your own wishlist or your assigned recipient wishlist.',
          'FORBIDDEN'
        );
      }
    }

    const wishlist = await repo.getWishlist(eventId, targetUserId);
    return jsonResponse(200, wishlist);
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
