'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createDynamoRepository } = require('../src/db/repositories');
const {
  MOCK_SDK_COMMANDS,
  createMockDynamoClient
} = require('../../database/src/clients/mockDynamoClient');
const { createLocalApp } = require('../local/server');

async function startTestServer(appOptions = {}) {
  const app = createLocalApp(appOptions);
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, baseUrl };
}

async function apiCall(baseUrl, method, path, { token, body, devSub } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (devSub) headers['x-dev-user-sub'] = devSub;

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

test('local Express adapter verifies Cognito ID tokens, blocks missing/invalid tokens, and isolates dev auth from production', async () => {
  const docClient = createMockDynamoClient();
  const repo = createDynamoRepository({ docClient, sdk: MOCK_SDK_COMMANDS });

  const TOKENS = {
    'valid-alex-jwt': {
      sub: 'cognito-sub-alex',
      email: 'alex.cognito@example.com',
      name: 'Alex Cognito'
    },
    'valid-elena-jwt': {
      sub: 'cognito-sub-elena',
      email: 'elena.cognito@example.com',
      name: 'Elena Cognito'
    }
  };

  const { server, baseUrl } = await startTestServer({
    repo,
    allowDevHeaders: false,
    verifyTokenFn: async (token) => {
      if (!TOKENS[token]) {
        throw new Error('Invalid or expired JWT');
      }
      return TOKENS[token];
    }
  });

  try {
    // Missing token -> 401
    const noAuth = await apiCall(baseUrl, 'GET', '/events');
    assert.equal(noAuth.status, 401);

    // Invalid / expired token -> 401
    const badAuth = await apiCall(baseUrl, 'GET', '/events', { token: 'expired-jwt' });
    assert.equal(badAuth.status, 401);

    // Dev header & dev: token blocked when allowDevHeaders is disabled
    const devHeaderBlocked = await apiCall(baseUrl, 'GET', '/events', { devSub: 'user-alex' });
    assert.equal(devHeaderBlocked.status, 401);
    const devBearerBlocked = await apiCall(baseUrl, 'GET', '/events', { token: 'dev:user-alex' });
    assert.equal(devBearerBlocked.status, 401);

    // Valid Cognito ID token succeeds
    const validAuth = await apiCall(baseUrl, 'GET', '/events', { token: 'valid-alex-jwt' });
    assert.equal(validAuth.status, 200);
    assert.deepEqual(validAuth.data.events, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // Also verify createLocalMockRepo & /health start completely empty with zero seeded demo data
  const { server: defaultSrv, baseUrl: defaultUrl } = await startTestServer({
    allowDevHeaders: false,
    verifyTokenFn: async (token) => {
      if (token === 'new-cognito-user') {
        return { sub: 'new-user-999', email: 'new@example.com', name: 'New User' };
      }
      throw new Error('Invalid');
    }
  });
  try {
    const health = await apiCall(defaultUrl, 'GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.seededEvents, undefined);
    assert.equal(health.data.sampleUsers, undefined);

    const newEvents = await apiCall(defaultUrl, 'GET', '/events', { token: 'new-cognito-user' });
    assert.equal(newEvents.status, 200);
    assert.deepEqual(newEvents.data.events, []);

    const newProfile = await apiCall(defaultUrl, 'GET', '/profile', { token: 'new-cognito-user' });
    assert.equal(newProfile.status, 200);
    assert.equal(newProfile.data.profile.fullName, 'New User');
    assert.equal(newProfile.data.profile.email, 'new@example.com');
  } finally {
    await new Promise((resolve) => defaultSrv.close(resolve));
  }

  // Ensure createLocalApp cannot run when NODE_ENV === 'production'
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    assert.throws(() => createLocalApp({ repo }), /cannot run in production/i);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
});

test('end-to-end event, wishlist (save/edit/delete), and profile persistence with two-user isolation', async () => {
  const docClient = createMockDynamoClient();
  const repo = createDynamoRepository({ docClient, sdk: MOCK_SDK_COMMANDS });

  const TOKENS = {
    'jwt-alex': {
      sub: 'sub-alex-101',
      email: 'alex@example.com',
      name: 'Alex Winter'
    },
    'jwt-elena': {
      sub: 'sub-elena-202',
      email: 'elena@example.com',
      name: 'Elena Green'
    }
  };

  const { server, baseUrl } = await startTestServer({
    repo,
    allowDevHeaders: false,
    verifyTokenFn: async (token) => {
      if (!TOKENS[token]) throw new Error('Invalid token');
      return TOKENS[token];
    }
  });

  try {
    // 1. Alex creates an event (with organizer identity derived strictly from Cognito sub)
    const createRes = await apiCall(baseUrl, 'POST', '/events', {
      token: 'jwt-alex',
      body: {
        name: 'Winter Persistence Party',
        description: 'Holiday exchange persisted in DynamoDB repo',
        eventDate: '2026-12-25',
        exchangeDate: '2026-12-25',
        minBudget: 20,
        maxBudget: 40,
        maxParticipants: 8,
        location: 'Main Lounge',
        group: 'Office & Team',
        organizerId: 'spoofed-id'
      }
    });
    assert.equal(createRes.status, 201);
    const createdEvent = createRes.data.event;
    assert.ok(createdEvent.eventId);
    assert.ok(createdEvent.inviteCode);
    assert.equal(createdEvent.organizerId, 'sub-alex-101');
    assert.equal(createdEvent.group, 'Office & Team');

    // Validation error propagates 400
    const badCreate = await apiCall(baseUrl, 'POST', '/events', {
      token: 'jwt-alex',
      body: { name: 'A', eventDate: 'bad-date', minBudget: 100, maxBudget: 10 }
    });
    assert.equal(badCreate.status, 400);

    // 2. Refresh / re-fetch events: Alex sees his event; Elena does NOT see Alex's private event
    const alexEvents = await apiCall(baseUrl, 'GET', '/events', { token: 'jwt-alex' });
    assert.equal(alexEvents.status, 200);
    assert.equal(alexEvents.data.events.length, 1);
    assert.equal(alexEvents.data.events[0].eventId, createdEvent.eventId);

    const elenaEventsBefore = await apiCall(baseUrl, 'GET', '/events', { token: 'jwt-elena' });
    assert.equal(elenaEventsBefore.status, 200);
    assert.equal(elenaEventsBefore.data.events.length, 0);

    // Unauthorized access by non-participant Elena -> 403
    const unauthDetails = await apiCall(baseUrl, 'GET', `/events/${createdEvent.eventId}`, {
      token: 'jwt-elena'
    });
    assert.equal(unauthDetails.status, 403);
    const unauthWishlist = await apiCall(baseUrl, 'GET', `/wishlist/${createdEvent.eventId}`, {
      token: 'jwt-elena'
    });
    assert.equal(unauthWishlist.status, 403);

    // 3. Elena joins via invite code & participants endpoint lists both
    const joinRes = await apiCall(baseUrl, 'POST', '/events/join', {
      token: 'jwt-elena',
      body: { inviteCode: createdEvent.inviteCode }
    });
    assert.equal(joinRes.status, 200);
    assert.equal(joinRes.data.event.eventId, createdEvent.eventId);

    const detailsRes = await apiCall(baseUrl, 'GET', `/events/${createdEvent.eventId}`, {
      token: 'jwt-alex'
    });
    assert.equal(detailsRes.status, 200);
    assert.equal(detailsRes.data.event.participants.length, 2);

    const participantsRes = await apiCall(
      baseUrl,
      'GET',
      `/events/${createdEvent.eventId}/participants`,
      { token: 'jwt-elena' }
    );
    assert.equal(participantsRes.status, 200);
    assert.equal(participantsRes.data.participants.length, 2);

    // 2b. Edit Event persistence & organizer ownership via PUT /events/:eventId
    // Elena (non-organizer participant) must receive 403
    const elenaEditEventRes = await apiCall(baseUrl, 'PUT', `/events/${createdEvent.eventId}`, {
      token: 'jwt-elena',
      body: { name: 'Elena Hijack Attempt' }
    });
    assert.equal(elenaEditEventRes.status, 403);

    // Alex (organizer) edits details while preserving eventId, inviteCode, and participants
    const alexEditEventRes = await apiCall(baseUrl, 'PUT', `/events/${createdEvent.eventId}`, {
      token: 'jwt-alex',
      body: {
        name: 'Winter Persistence Party Updated',
        description: 'Updated exchange details preserved in repo',
        eventDate: '2026-12-26',
        exchangeDate: '2026-12-28',
        minBudget: 25,
        maxBudget: 50,
        maxParticipants: 10,
        location: 'Winter Hall'
      }
    });
    assert.equal(alexEditEventRes.status, 200);
    assert.equal(alexEditEventRes.data.event.eventId, createdEvent.eventId);
    assert.equal(alexEditEventRes.data.event.inviteCode, createdEvent.inviteCode);
    assert.equal(alexEditEventRes.data.event.name, 'Winter Persistence Party Updated');
    assert.equal(alexEditEventRes.data.event.participants.length, 2);

    // Simulated page refresh: re-fetching event details & events reflects updated values cleanly
    const refreshedDetails = await apiCall(baseUrl, 'GET', `/events/${createdEvent.eventId}`, {
      token: 'jwt-alex'
    });
    assert.equal(refreshedDetails.status, 200);
    assert.equal(refreshedDetails.data.event.name, 'Winter Persistence Party Updated');
    assert.equal(refreshedDetails.data.event.location, 'Winter Hall');
    assert.equal(refreshedDetails.data.event.inviteCode, createdEvent.inviteCode);
    assert.equal(refreshedDetails.data.event.participants.length, 2);

    // 3b. Restrictions persistence via POST /restrictions and GET /restrictions?eventId=...
    const initialRestrictionsRes = await apiCall(
      baseUrl,
      'GET',
      `/restrictions?eventId=${encodeURIComponent(createdEvent.eventId)}`,
      { token: 'jwt-alex' }
    );
    assert.equal(initialRestrictionsRes.status, 200);
    assert.deepEqual(initialRestrictionsRes.data.restrictions, []);

    const elenaGetRest = await apiCall(
      baseUrl,
      'GET',
      `/restrictions?eventId=${encodeURIComponent(createdEvent.eventId)}`,
      { token: 'jwt-elena' }
    );
    assert.equal(elenaGetRest.status, 403);

    const saveRestRes = await apiCall(baseUrl, 'POST', '/restrictions', {
      token: 'jwt-alex',
      body: {
        eventId: createdEvent.eventId,
        restrictions: [
          {
            giverId: 'sub-alex-101',
            excludedRecipientId: 'sub-elena-202',
            mutual: true
          }
        ]
      }
    });
    assert.equal(saveRestRes.status, 200);
    assert.equal(saveRestRes.data.restrictionCount, 2);

    const refreshedRestrictionsRes = await apiCall(
      baseUrl,
      'GET',
      `/restrictions?eventId=${encodeURIComponent(createdEvent.eventId)}`,
      { token: 'jwt-alex' }
    );
    assert.equal(refreshedRestrictionsRes.status, 200);
    assert.equal(refreshedRestrictionsRes.data.restrictions.length, 2);

    // 4. Wishlists: save, retrieve, edit, delete, and isolate between Alex & Elena
    const saveAlexWish = await apiCall(baseUrl, 'POST', '/wishlist', {
      token: 'jwt-alex',
      body: {
        eventId: createdEvent.eventId,
        userId: 'sub-elena-202', // Attempted spoof must be ignored
        items: [
          {
            name: 'Coffee Kettle',
            description: 'Gooseneck matte black kettle',
            category: 'Home & Kitchen',
            estimatedPrice: 38,
            productLink: 'https://example.com/kettle'
          }
        ]
      }
    });
    assert.equal(saveAlexWish.status, 200);
    const giftId = saveAlexWish.data.wishlist.items[0].giftId;
    assert.ok(giftId);

    const getAlexWish = await apiCall(baseUrl, 'GET', `/wishlist/${createdEvent.eventId}`, {
      token: 'jwt-alex'
    });
    assert.equal(getAlexWish.status, 200);
    assert.equal(getAlexWish.data.userId, 'sub-alex-101');
    assert.equal(getAlexWish.data.items.length, 1);

    // Elena has empty own wishlist and cannot view Alex's wishlist directly (403)
    const getElenaOwnWish = await apiCall(baseUrl, 'GET', `/wishlist/${createdEvent.eventId}`, {
      token: 'jwt-elena'
    });
    assert.equal(getElenaOwnWish.status, 200);
    assert.equal(getElenaOwnWish.data.items.length, 0);

    const elenaReadAlexWish = await apiCall(
      baseUrl,
      'GET',
      `/wishlist/${createdEvent.eventId}?targetUserId=sub-alex-101`,
      { token: 'jwt-elena' }
    );
    assert.equal(elenaReadAlexWish.status, 403);

    // Elena cannot edit or delete Alex's gift item (404 scoped to Elena's key)
    const elenaEditAlex = await apiCall(
      baseUrl,
      'PUT',
      `/wishlist/${createdEvent.eventId}/${giftId}`,
      {
        token: 'jwt-elena',
        body: {
          name: 'Tampered Gift',
          description: 'Unauthorized edit',
          category: 'Other',
          estimatedPrice: 10
        }
      }
    );
    assert.equal(elenaEditAlex.status, 404);

    const elenaDeleteAlex = await apiCall(
      baseUrl,
      'DELETE',
      `/wishlist/${createdEvent.eventId}/${giftId}`,
      { token: 'jwt-elena' }
    );
    assert.equal(elenaDeleteAlex.status, 404);

    // Alex edits & persists item, then refreshes
    const editRes = await apiCall(
      baseUrl,
      'PUT',
      `/wishlist/${createdEvent.eventId}/${giftId}`,
      {
        token: 'jwt-alex',
        body: {
          name: 'Electric Pour-Over Kettle',
          description: 'Updated gooseneck model',
          category: 'Home & Kitchen',
          estimatedPrice: 44.5,
          productLink: 'https://example.com/electric-kettle'
        }
      }
    );
    assert.equal(editRes.status, 200);
    assert.equal(editRes.data.item.name, 'Electric Pour-Over Kettle');

    const afterEditWish = await apiCall(baseUrl, 'GET', `/wishlist/${createdEvent.eventId}`, {
      token: 'jwt-alex'
    });
    assert.equal(afterEditWish.data.items[0].name, 'Electric Pour-Over Kettle');
    assert.equal(afterEditWish.data.items[0].estimatedPrice, 44.5);

    // Alex deletes item, then refreshes
    const delRes = await apiCall(
      baseUrl,
      'DELETE',
      `/wishlist/${createdEvent.eventId}/${giftId}`,
      { token: 'jwt-alex' }
    );
    assert.equal(delRes.status, 200);

    const afterDelWish = await apiCall(baseUrl, 'GET', `/wishlist/${createdEvent.eventId}`, {
      token: 'jwt-alex'
    });
    assert.equal(afterDelWish.data.items.length, 0);

    // 5. Profiles: retrieve, update, reload, enforce read-only Cognito email, isolate two users
    const initProfAlex = await apiCall(baseUrl, 'GET', '/profile', { token: 'jwt-alex' });
    assert.equal(initProfAlex.status, 200);
    assert.equal(initProfAlex.data.profile.email, 'alex@example.com');
    assert.equal(initProfAlex.data.profile.emailReadOnly, true);

    const updateProfAlex = await apiCall(baseUrl, 'PUT', '/profile', {
      token: 'jwt-alex',
      body: {
        fullName: 'Alexander Winter',
        email: 'spoofed-new-email@evil.example',
        phone: '+1 (555) 777-8899',
        emailNotifications: false,
        privacyMode: true,
        preferences: {
          favoriteColors: 'Forest Green & Cream',
          hobbies: 'Espresso brewing',
          giftStyle: 'Minimalist useful gear',
          avoidances: 'Dairy'
        }
      }
    });
    assert.equal(updateProfAlex.status, 200);
    assert.equal(updateProfAlex.data.profile.fullName, 'Alexander Winter');
    assert.equal(updateProfAlex.data.profile.email, 'alex@example.com'); // Cognito email preserved
    assert.equal(updateProfAlex.data.profile.preferences.favoriteColors, 'Forest Green & Cream');

    const reloadedProfAlex = await apiCall(baseUrl, 'GET', '/profile', { token: 'jwt-alex' });
    assert.equal(reloadedProfAlex.data.profile.fullName, 'Alexander Winter');
    assert.equal(reloadedProfAlex.data.profile.phone, '+1 (555) 777-8899');
    assert.equal(reloadedProfAlex.data.profile.emailNotifications, false);
    assert.deepEqual(reloadedProfAlex.data.profile.preferences, {
      favoriteColors: 'Forest Green & Cream',
      hobbies: 'Espresso brewing',
      giftStyle: 'Minimalist useful gear',
      avoidances: 'Dairy'
    });

    // Elena's profile & preferences are completely isolated from Alex's updates
    const profElena = await apiCall(baseUrl, 'GET', '/profile', { token: 'jwt-elena' });
    assert.equal(profElena.status, 200);
    assert.equal(profElena.data.profile.sub, 'sub-elena-202');
    assert.equal(profElena.data.profile.fullName, 'Elena Green');
    assert.equal(profElena.data.profile.phone, '');
    assert.deepEqual(profElena.data.profile.preferences, {
      favoriteColors: '',
      hobbies: '',
      giftStyle: '',
      avoidances: ''
    });

    // 6. Removing / clearing gift preferences persists after reload
    const clearSomePrefsRes = await apiCall(baseUrl, 'PUT', '/profile', {
      token: 'jwt-alex',
      body: {
        fullName: 'Alexander Winter',
        phone: '+1 (555) 777-8899',
        emailNotifications: false,
        privacyMode: true,
        preferences: {
          favoriteColors: '',
          hobbies: 'Espresso brewing',
          giftStyle: '',
          avoidances: 'Dairy'
        }
      }
    });
    assert.equal(clearSomePrefsRes.status, 200);
    assert.deepEqual(clearSomePrefsRes.data.profile.preferences, {
      favoriteColors: '',
      hobbies: 'Espresso brewing',
      giftStyle: '',
      avoidances: 'Dairy'
    });

    const reloadedClearedProf = await apiCall(baseUrl, 'GET', '/profile', { token: 'jwt-alex' });
    assert.equal(reloadedClearedProf.status, 200);
    assert.deepEqual(reloadedClearedProf.data.profile.preferences, {
      favoriteColors: '',
      hobbies: 'Espresso brewing',
      giftStyle: '',
      avoidances: 'Dairy'
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('extractUserFromClaims ignores raw UUID cognito:username and getMyAssignment honors cleared profile preferences', async () => {
  const { extractUserFromClaims } = require('../src/auth/cognitoAuth');
  const { createHandler: createGetMyAssignmentHandler } = require('../src/handlers/getMyAssignment');

  const uuidSub = 'aoac20dc-a091-70b5-c9f0-0d14e731fd87';
  const extracted = extractUserFromClaims({
    sub: uuidSub,
    email: 'winter.guest@example.com',
    'cognito:username': uuidSub
  });
  assert.equal(extracted.sub, uuidSub);
  assert.equal(extracted.email, 'winter.guest@example.com');
  assert.equal(extracted.name, 'Winter Guest');

  const handler = createGetMyAssignmentHandler({
    authenticate: async () => ({ sub: 'giver-1', email: 'giver@example.com', name: 'Giver' }),
    repo: {
      getEventById: async () => ({
        eventId: 'evt-1',
        name: 'Winter Exchange',
        exchangeDate: '2026-12-25',
        minBudget: 15,
        maxBudget: 35,
        status: 'ASSIGNED'
      }),
      getAssignmentForGiver: async () => ({ eventId: 'evt-1', giverId: 'giver-1', recipientId: 'rec-1' }),
      getParticipant: async () => ({ userId: 'rec-1', name: 'Alex Snow', status: 'ACTIVE' }),
      getUserProfile: async () => ({
        userId: 'rec-1',
        fullName: 'Alex Snow',
        preferences: {
          favoriteColors: '',
          hobbies: 'Hiking',
          giftStyle: '',
          avoidances: 'Peanuts'
        }
      }),
      getWishlist: async () => ({
        items: [],
        preferences: {
          favoriteColors: 'Stale Red',
          hobbies: 'Stale Old Hobby',
          giftStyle: 'Stale Gift Style',
          avoidances: ''
        }
      })
    }
  });

  const res = await handler({
    queryStringParameters: { eventId: 'evt-1' },
    headers: {}
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.deepEqual(body.recipient.preferences, {
    favoriteColors: '',
    hobbies: 'Hiking',
    giftStyle: '',
    avoidances: 'Peanuts'
  });
});
