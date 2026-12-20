'use strict';

const { assertParticipant, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('DeleteWishlistItem', async (event) => {
    const caller = await authenticate(event);
    const params = (event && event.pathParameters) || {};
    const eventId = requireNonEmptyString(params.eventId, 'eventId', { min: 2, max: 100 });
    const giftId = requireNonEmptyString(params.giftId, 'giftId', { min: 1, max: 100 });

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    if (!eventRecord) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    const membership = await repo.getParticipant(eventId, caller.sub);
    assertParticipant(membership);

    await repo.deleteWishlistItem(eventId, caller.sub, giftId);

    return jsonResponse(200, {
      message: 'Wishlist item deleted successfully.',
      eventId,
      giftId
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
