'use strict';

const { assertOrganizer, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { jsonResponse, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString } = require('../utils/validation');

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('GetRestrictions', async (event) => {
    const caller = await authenticate(event);
    const query = (event && event.queryStringParameters) || {};
    const pathParams = (event && event.pathParameters) || {};
    const eventId = requireNonEmptyString(
      query.eventId || pathParams.eventId,
      'eventId',
      { min: 2, max: 100 }
    );

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    assertOrganizer(eventRecord, caller);

    const restrictions = await repo.listRestrictions(eventId);

    return jsonResponse(200, {
      eventId,
      restrictions: Array.isArray(restrictions) ? restrictions : []
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
