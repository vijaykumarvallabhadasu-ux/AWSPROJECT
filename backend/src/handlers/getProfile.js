'use strict';

const { authenticateRequest } = require('../auth/cognitoAuth');
const { createDynamoRepository } = require('../db/repositories');
const { jsonResponse, withHttpHandler } = require('../utils/http');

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

  return withHttpHandler('GetProfile', async (event) => {
    const caller = await authenticate(event);
    const repo = getRepo();

    const stored = await repo.getUserProfile(caller.sub);

    return jsonResponse(200, {
      profile: {
        sub: caller.sub,
        fullName: (stored && stored.fullName) || caller.name || 'Secret Santa Member',
        email: caller.email || '',
        emailReadOnly: true,
        phone: (stored && stored.phone) || '',
        emailNotifications:
          stored && typeof stored.emailNotifications === 'boolean'
            ? stored.emailNotifications
            : true,
        privacyMode:
          stored && typeof stored.privacyMode === 'boolean' ? stored.privacyMode : true,
        preferences: normalizePreferences(stored && stored.preferences),
        updatedAt: (stored && stored.updatedAt) || null
      }
    });
  });
}

exports.createHandler = createHandler;
exports.handler = createHandler();
