'use strict';

const { assertParticipant, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString, validateWishlistItemPayload } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('UpdateWishlistItem', async (event) => {
    const caller = await authenticate(event);
    const params = (event && event.pathParameters) || {};
    const eventId = requireNonEmptyString(params.eventId, 'eventId', { min: 2, max: 100 });
    const giftId = requireNonEmptyString(params.giftId, 'giftId', { min: 1, max: 100 });
    const body = parseJsonBody(event);
    const updates = validateWishlistItemPayload(body);

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    if (!eventRecord) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    const membership = await repo.getParticipant(eventId, caller.sub);
    assertParticipant(membership);

    const updatedItem = await repo.updateWishlistItem(eventId, caller.sub, giftId, updates);

    return jsonResponse(200, {
      message: 'Wishlist item updated successfully.',
      eventId,
      item: updatedItem
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
