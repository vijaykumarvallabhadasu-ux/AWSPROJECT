'use strict';

const { getConfig } = require('../config/env');

/**
 * Builds standard CORS + security headers for API Gateway responses.
 * @returns {Record<string, string>}
 */
function buildCorsHeaders() {
  const { allowedOrigin } = getConfig();
  const origin = allowedOrigin && !allowedOrigin.startsWith('<') ? allowedOrigin : '*';

  return {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Cache-Control': 'no-store'
  };
}

/**
 * Creates a standardized API Gateway Lambda proxy response.
 * @param {number} statusCode
 * @param {unknown} body
 * @returns {{ statusCode: number, headers: Record<string, string>, body: string }}
 */
function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: buildCorsHeaders(),
    body: JSON.stringify(body)
  };
}

/**
 * Safely parses JSON request bodies from API Gateway events.
 * @param {object} event
 * @returns {Record<string, unknown>}
 */
function parseJsonBody(event) {
  if (!event || event.body === undefined || event.body === null || event.body === '') {
    return {};
  }

  if (typeof event.body === 'object') {
    return event.body;
  }

  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw createHttpError(400, 'Request body must be a valid JSON object.');
    }
    return parsed;
  } catch (err) {
    if (err.statusCode) throw err;
    throw createHttpError(400, 'Malformed JSON in request body.');
  }
}

/**
 * Creates an Error object carrying an HTTP status code and machine-readable code.
 * @param {number} statusCode
 * @param {string} message
 * @param {string} [code='BAD_REQUEST']
 * @param {unknown} [details=undefined]
 */
function createHttpError(statusCode, message, code = 'BAD_REQUEST', details = undefined) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  if (details !== undefined) {
    error.details = details;
  }
  return error;
}

/**
 * Converts thrown errors into safe HTTP responses without leaking stack traces
 * or sensitive assignment information into logs.
 *
 * @param {unknown} error
 * @param {string} handlerName
 */
function handleLambdaError(error, handlerName) {
  const statusCode =
    error && typeof error.statusCode === 'number' ? error.statusCode : 500;
  const code = (error && error.code) || (statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
  const message =
    statusCode >= 500 && statusCode !== 500
      ? 'An internal server error occurred.'
      : (error && error.message) || 'An unexpected error occurred.';

  // Log only operational metadata (never log user payloads or assignment pairings).
  if (statusCode >= 500) {
    console.error(`[${handlerName}] ${code}:`, error && error.message ? error.message : error);
  }

  const payload = {
    error: code,
    message: statusCode === 500 && code === 'INTERNAL_ERROR'
      ? 'An internal server error occurred.'
      : message
  };

  if (error && error.details !== undefined && statusCode < 500) {
    payload.details = error.details;
  }

  return jsonResponse(statusCode, payload);
}

/**
 * Wraps an async Lambda handler with OPTIONS preflight support and centralized error handling.
 * @param {string} handlerName
 * @param {(event: object, context: object) => Promise<object>} fn
 */
function withHttpHandler(handlerName, fn) {
  return async (event = {}, context = {}) => {
    const method =
      (event.requestContext &&
        event.requestContext.http &&
        event.requestContext.http.method) ||
      event.httpMethod;

    if (method === 'OPTIONS') {
      return jsonResponse(204, {});
    }

    try {
      return await fn(event, context);
    } catch (error) {
      return handleLambdaError(error, handlerName);
    }
  };
}

module.exports = {
  buildCorsHeaders,
  createHttpError,
  handleLambdaError,
  jsonResponse,
  parseJsonBody,
  withHttpHandler
};
