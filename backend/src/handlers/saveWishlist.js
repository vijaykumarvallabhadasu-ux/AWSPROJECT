'use strict';

const { assertParticipant, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { validateSaveWishlistPayload } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('SaveWishlist', async (event) => {
    const caller = await authenticate(event);
    const body = parseJsonBody(event);
    const { eventId, items, preferences } = validateSaveWishlistPayload(body);

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    if (!eventRecord) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    const membership = await repo.getParticipant(eventId, caller.sub);
    assertParticipant(membership);

    const saved = await repo.saveWishlist(eventId, caller.sub, items, preferences);

    return jsonResponse(200, {
      message: 'Wishlist saved successfully.',
      wishlist: saved
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
