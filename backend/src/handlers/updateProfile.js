'use strict';

const { authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { jsonResponse, parseJsonBody, withHttpHandler } = require('../utils/http');
const { validateUpdateProfilePayload } = require('../utils/validation');

function normalizePreferences(raw) {
  const prefs = raw && typeof raw === 'object' ? raw : {};
  return {
    favoriteColors: String(prefs.favoriteColors || ''),
    hobbies: String(prefs.hobbies || ''),
    giftStyle: String(prefs.giftStyle || ''),
    avoidances: String(prefs.avoidances || '')
  };
}

function createHandler(deps = {}) {
  const authenticate = deps.authenticate || authenticateRequest;
  const getRepo = () => deps.repo || createDynamoRepository();

  return withHttpHandler('UpdateProfile', async (event) => {
    const caller = await authenticate(event);
    const body = parseJsonBody(event);
    const updates = validateUpdateProfilePayload(body);

    const repo = getRepo();
    const existing = await repo.getUserProfile(caller.sub);

    const emailNotifications =
      updates.emailNotifications !== undefined
        ? updates.emailNotifications
        : existing && typeof existing.emailNotifications === 'boolean'
          ? existing.emailNotifications
          : true;

    const privacyMode =
      updates.privacyMode !== undefined
        ? updates.privacyMode
        : existing && typeof existing.privacyMode === 'boolean'
          ? existing.privacyMode
          : true;

    const preferences =
      updates.preferences !== undefined
        ? normalizePreferences(updates.preferences)
        : normalizePreferences(existing && existing.preferences);

    // Cognito is authoritative for login email; DynamoDB only stores mutable profile fields keyed by caller.sub.
    const saved = await repo.upsertUserProfile(caller.sub, {
      fullName: updates.fullName,
      phone: updates.phone,
      emailNotifications,
      privacyMode,
      preferences
    });

    return jsonResponse(200, {
      message: 'Profile updated successfully.',
      profile: {
        sub: caller.sub,
        fullName: saved.fullName,
        email: caller.email || '',
        emailReadOnly: true,
        phone: saved.phone || '',
        emailNotifications: Boolean(saved.emailNotifications),
        privacyMode: Boolean(saved.privacyMode),
        preferences: normalizePreferences(saved.preferences || preferences),
        updatedAt: saved.updatedAt
      }
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
