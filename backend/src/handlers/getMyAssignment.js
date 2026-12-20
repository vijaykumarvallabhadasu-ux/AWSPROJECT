'use strict';

const { assertParticipant, authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { createHttpError, jsonResponse, withHttpHandler } = require('../utils/http');
const { requireNonEmptyString } = require('../utils/validation');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function computeInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'SS';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function resolveSafeDisplayName(recipientUserProfile, recipientParticipant, recipientId) {
  const candidates = [
    recipientUserProfile && recipientUserProfile.fullName,
    recipientParticipant && recipientParticipant.name
  ];

  for (const candidate of candidates) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (!trimmed) continue;
    if (recipientId && trimmed === String(recipientId)) continue;
    if (UUID_RE.test(trimmed)) continue;
    if (trimmed.includes('@')) continue;
    return trimmed;
  }

  return 'Assigned Participant';
}

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('GetMyAssignment', async (event) => {
    const caller = await authenticate(event);
    const query = (event && event.queryStringParameters) || {};
    const eventId = requireNonEmptyString(query.eventId, 'eventId', { min: 2, max: 100 });

    const repo = getRepo();
    const eventRecord = await repo.getEventById(eventId);
    if (!eventRecord) {
      throw createHttpError(404, 'Event not found.', 'EVENT_NOT_FOUND');
    }

    const membership = await repo.getParticipant(eventId, caller.sub);
    assertParticipant(membership);

    // Query strictly by authenticated caller's `sub` so users can never view others' assignments.
    const assignment = await repo.getAssignmentForGiver(eventId, caller.sub);
    if (!assignment) {
      throw createHttpError(
        404,
        'Assignments have not been generated for this event yet.',
        'ASSIGNMENT_NOT_READY'
      );
    }

    const recipientProfile = await repo.getParticipant(eventId, assignment.recipientId);
    const recipientUserProfile =
      typeof repo.getUserProfile === 'function'
        ? await repo.getUserProfile(assignment.recipientId)
        : null;
    const recipientWishlist = await repo.getWishlist(eventId, assignment.recipientId);
    const recipientName = resolveSafeDisplayName(
      recipientUserProfile,
      recipientProfile,
      assignment.recipientId
    );

    const profilePrefs = (recipientUserProfile && recipientUserProfile.preferences) || {};
    const wishlistPrefs = (recipientWishlist && recipientWishlist.preferences) || {};
    const pickPref = (key) =>
      Object.prototype.hasOwnProperty.call(profilePrefs, key)
        ? String(profilePrefs[key] || '')
        : String(wishlistPrefs[key] || '');
    const mergedPreferences = {
      favoriteColors: pickPref('favoriteColors'),
      hobbies: pickPref('hobbies'),
      giftStyle: pickPref('giftStyle'),
      avoidances: pickPref('avoidances')
    };

    return jsonResponse(200, {
      eventId: eventRecord.eventId,
      eventName: eventRecord.name,
      exchangeDate: eventRecord.exchangeDate || eventRecord.eventDate,
      recipient: {
        userId: assignment.recipientId,
        fullName: recipientName,
        initials: computeInitials(recipientName),
        budgetRange: `$${eventRecord.minBudget} – $${eventRecord.maxBudget}`,
        wishlist: recipientWishlist.items || [],
        preferences: mergedPreferences
      }
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
