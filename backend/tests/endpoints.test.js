'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const createEventMod = require('../src/handlers/createEvent');
const getEventsMod = require('../src/handlers/getEvents');
const joinEventMod = require('../src/handlers/joinEvent');
const getParticipantsMod = require('../src/handlers/getParticipants');
const saveWishlistMod = require('../src/handlers/saveWishlist');
const getWishlistMod = require('../src/handlers/getWishlist');
const saveRestrictionsMod = require('../src/handlers/saveRestrictions');
const getRestrictionsMod = require('../src/handlers/getRestrictions');
const updateEventMod = require('../src/handlers/updateEvent');
const generateAssignmentsMod = require('../src/handlers/generateAssignments');
const getMyAssignmentMod = require('../src/handlers/getMyAssignment');
const handleDropoutMod = require('../src/handlers/handleParticipantDropout');

/**
 * In-memory repository implementing the exact interface of repositories.js
 * for isolated Lambda handler testing without live DynamoDB.
 */
function createMockRepo() {
  const events = new Map();
  const participants = new Map(); // eventId -> Map<userId, record>
  const wishlists = new Map(); // `${eventId}#${userId}` -> { eventId, userId, items, preferences }
  const restrictions = new Map(); // eventId -> Array
  const assignments = new Map(); // eventId -> Map<giverId, record>
  const profiles = new Map(); // userId -> profile

  return {
    async createEvent(record) {
      events.set(record.eventId, { ...record });
      return record;
    },
    async getEventById(eventId) {
      const evt = events.get(eventId);
      return evt ? { ...evt } : null;
    },
    async getEventByInviteCode(inviteCode) {
      for (const evt of events.values()) {
        if (evt.inviteCode === inviteCode) return { ...evt };
      }
      return null;
    },
    async updateEventStatus(eventId, status, extra = {}) {
      const evt = events.get(eventId);
      if (!evt) return null;
      const updated = { ...evt, status, ...extra };
      events.set(eventId, updated);
      return updated;
    },
    async updateEvent(eventId, updates = {}) {
      const evt = events.get(eventId);
      if (!evt) return null;
      const ALLOWED = ['name', 'description', 'eventDate', 'exchangeDate', 'minBudget', 'maxBudget', 'maxParticipants', 'location'];
      const updated = { ...evt, updatedAt: new Date().toISOString() };
      for (const key of ALLOWED) {
        if (updates[key] !== undefined) updated[key] = updates[key];
      }
      events.set(eventId, updated);
      return { ...updated };
    },
    async addParticipant(record) {
      if (!participants.has(record.eventId)) {
        participants.set(record.eventId, new Map());
      }
      participants.get(record.eventId).set(record.userId, { ...record });
      return record;
    },
    async getParticipant(eventId, userId) {
      return participants.get(eventId)?.get(userId) || null;
    },
    async listEventParticipants(eventId) {
      return [...(participants.get(eventId)?.values() || [])];
    },
    async listUserMemberships(userId) {
      const list = [];
      for (const evtMap of participants.values()) {
        if (evtMap.has(userId)) list.push({ ...evtMap.get(userId) });
      }
      return list;
    },
    async markParticipantDropped(eventId, userId, reason = '') {
      const p = participants.get(eventId)?.get(userId);
      if (!p) return null;
      const updated = { ...p, status: 'DROPPED', dropReason: reason };
      participants.get(eventId).set(userId, updated);
      return updated;
    },
    async saveWishlist(eventId, userId, items, preferences) {
      const data = { eventId, userId, items, preferences: preferences || {} };
      wishlists.set(`${eventId}#${userId}`, data);
      return data;
    },
    async getWishlist(eventId, userId) {
      return wishlists.get(`${eventId}#${userId}`) || { eventId, userId, items: [], preferences: {} };
    },
    async saveRestrictions(eventId, list) {
      restrictions.set(eventId, [...list]);
      return list;
    },
    async listRestrictions(eventId) {
      return [...(restrictions.get(eventId) || [])];
    },
    async replaceAssignments(eventId, list) {
      const map = new Map();
      for (const item of list) {
        map.set(item.giverId, { eventId, ...item });
      }
      assignments.set(eventId, map);
      return list.length;
    },
    async getAssignmentForGiver(eventId, giverId) {
      return assignments.get(eventId)?.get(giverId) || null;
    },
    async getUserProfile(userId) {
      return profiles.get(userId) ? { ...profiles.get(userId) } : null;
    },
    async upsertUserProfile(userId, updates) {
      const saved = { userId, ...updates };
      profiles.set(userId, saved);
      return { ...saved };
    }
  };
}

function cognitoEvent(user, { body, pathParameters, queryStringParameters } = {}) {
  return {
    requestContext: {
      http: { method: 'POST' },
      authorizer: {
        jwt: {
          claims: user
            ? { sub: user.sub, email: user.email, name: user.name }
            : null
        }
      }
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    pathParameters,
    queryStringParameters
  };
}

test('full end-to-end Secret Santa workflow across all 10 Lambda endpoints', async () => {
  const repo = createMockRepo();

  const createEvent = createEventMod.createHandler({ repo });
  const getEvents = getEventsMod.createHandler({ repo });
  const joinEvent = joinEventMod.createHandler({ repo });
  const getParticipants = getParticipantsMod.createHandler({ repo });
  const saveWishlist = saveWishlistMod.createHandler({ repo });
  const getWishlist = getWishlistMod.createHandler({ repo });
  const saveRestrictions = saveRestrictionsMod.createHandler({ repo });
  const generateAssignments = generateAssignmentsMod.createHandler({ repo });
  const getMyAssignment = getMyAssignmentMod.createHandler({ repo });
  const handleDropout = handleDropoutMod.createHandler({ repo });

  const host = { sub: 'sub-host', email: 'host@example.com', name: 'Alex Winter' };
  const p2 = { sub: 'sub-elena', email: 'elena@example.com', name: 'Elena Green' };
  const p3 = { sub: 'sub-noah', email: 'noah@example.com', name: 'Noah Holly' };
  const p4 = { sub: 'sub-maya', email: 'maya@example.com', name: 'Maya Frost' };
  const p5 = { sub: 'sub-liam', email: 'liam@example.com', name: 'Liam Pine' };
  const outsider = { sub: 'sub-outsider', email: 'out@example.com', name: 'Outsider' };

  // 0. Unauthenticated request is rejected with 401
  const unauthRes = await getEvents({ headers: {} });
  assert.equal(unauthRes.statusCode, 401);

  // 1. CreateEvent
  const createRes = await createEvent(
    cognitoEvent(host, {
      body: {
        name: 'North Pole Exchange',
        description: 'Team holiday swap',
        eventDate: '2026-12-24',
        exchangeDate: '2026-12-24',
        minBudget: 20,
        maxBudget: 40,
        maxParticipants: 10,
        location: 'Main Lounge'
      }
    })
  );
  assert.equal(createRes.statusCode, 201);
  const created = JSON.parse(createRes.body).event;
  assert.ok(created.eventId);
  assert.ok(created.inviteCode);

  // 2. JoinEvent (p2, p3, p4, p5 join; duplicate join rejected with 409)
  for (const user of [p2, p3, p4, p5]) {
    const joinRes = await joinEvent(cognitoEvent(user, { body: { inviteCode: created.inviteCode } }));
    assert.equal(joinRes.statusCode, 200);
  }
  const dupRes = await joinEvent(cognitoEvent(p2, { body: { inviteCode: created.inviteCode } }));
  assert.equal(dupRes.statusCode, 409);

  // 3. GetEvents (host gets inviteCode; participant does not)
  const hostEventsRes = await getEvents(cognitoEvent(host));
  assert.equal(hostEventsRes.statusCode, 200);
  assert.equal(JSON.parse(hostEventsRes.body).events[0].inviteCode, created.inviteCode);

  const p2EventsRes = await getEvents(cognitoEvent(p2));
  assert.equal(JSON.parse(p2EventsRes.body).events[0].inviteCode, undefined);

  // 4. GetParticipants (outsider blocked with 403; active member succeeds)
  const outsiderParticipantsRes = await getParticipants(
    cognitoEvent(outsider, { pathParameters: { eventId: created.eventId } })
  );
  assert.equal(outsiderParticipantsRes.statusCode, 403);

  const partsRes = await getParticipants(
    cognitoEvent(p2, { pathParameters: { eventId: created.eventId } })
  );
  assert.equal(partsRes.statusCode, 200);
  assert.equal(JSON.parse(partsRes.body).participants.length, 5);

  // 5. SaveWishlist & GetWishlist
  for (const user of [host, p2, p3, p4, p5]) {
    const saveRes = await saveWishlist(
      cognitoEvent(user, {
        body: {
          eventId: created.eventId,
          items: [
            {
              name: `${user.name} Gift Idea`,
              description: 'Cozy holiday item',
              category: 'Cozy & Apparel',
              estimatedPrice: 25
            }
          ],
          preferences: { favoriteColors: 'Forest Green' }
        }
      })
    );
    assert.equal(saveRes.statusCode, 200);
  }

  // Own wishlist allowed; snooping another user's wishlist before/without assignment blocked with 403
  const snoopRes = await getWishlist(
    cognitoEvent(p2, {
      pathParameters: { eventId: created.eventId },
      queryStringParameters: { targetUserId: p3.sub }
    })
  );
  assert.equal(snoopRes.statusCode, 403);

  // 6. SaveRestrictions (non-organizer gets 403; organizer saves mutual exclusion)
  const nonOrgRes = await saveRestrictions(
    cognitoEvent(p2, {
      body: {
        eventId: created.eventId,
        restrictions: [{ giverId: host.sub, excludedRecipientId: p2.sub, mutual: true }]
      }
    })
  );
  assert.equal(nonOrgRes.statusCode, 403);

  const orgRestRes = await saveRestrictions(
    cognitoEvent(host, {
      body: {
        eventId: created.eventId,
        restrictions: [{ giverId: host.sub, excludedRecipientId: p2.sub, mutual: true }]
      }
    })
  );
  assert.equal(orgRestRes.statusCode, 200);
  assert.equal(JSON.parse(orgRestRes.body).restrictionCount, 2);

  // 7. GenerateAssignments (returns summary only, never exposes pairings, prevents duplicate draws)
  const genRes = await generateAssignments(
    cognitoEvent(host, { body: { eventId: created.eventId } })
  );
  assert.equal(genRes.statusCode, 200);
  const genBody = JSON.parse(genRes.body);
  assert.equal(genBody.status, 'DRAW_COMPLETED');
  assert.equal(genBody.message, 'Secret Santa Draw Completed');
  assert.equal(genBody.participantCount, 5);
  assert.equal(genBody.assignments, undefined);

  // Duplicate draw attempt must be rejected cleanly with 409 DRAW_ALREADY_COMPLETED
  const dupGenRes = await generateAssignments(
    cognitoEvent(host, { body: { eventId: created.eventId } })
  );
  assert.equal(dupGenRes.statusCode, 409);
  assert.equal(JSON.parse(dupGenRes.body).error, 'DRAW_ALREADY_COMPLETED');

  // Non-organizer cannot trigger draw
  const nonOrgGenRes = await generateAssignments(
    cognitoEvent(p2, { body: { eventId: created.eventId } })
  );
  assert.equal(nonOrgGenRes.statusCode, 403);

  // 8. GetMyAssignment (each participant receives only their own match & recipient wishlist)
  const hostAssignRes = await getMyAssignment(
    cognitoEvent(host, { queryStringParameters: { eventId: created.eventId } })
  );
  assert.equal(hostAssignRes.statusCode, 200);
  const hostAssign = JSON.parse(hostAssignRes.body);
  assert.notEqual(hostAssign.recipient.userId, host.sub);
  assert.notEqual(hostAssign.recipient.userId, p2.sub); // Restriction respected
  assert.equal(hostAssign.recipient.wishlist.length, 1);

  // Assigned giver CAN view their assigned recipient's wishlist via GetWishlist
  const authorizedWishRes = await getWishlist(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      queryStringParameters: { targetUserId: hostAssign.recipient.userId }
    })
  );
  assert.equal(authorizedWishRes.statusCode, 200);

  // 9. HandleParticipantDropout (drop p4 -> regenerate valid assignments for remaining 4)
  const dropRes = await handleDropout(
    cognitoEvent(host, {
      body: {
        eventId: created.eventId,
        participantId: p4.sub,
        reason: 'Traveling',
        regenerate: true
      }
    })
  );
  assert.equal(dropRes.statusCode, 200);
  const dropBody = JSON.parse(dropRes.body);
  assert.equal(dropBody.regenerated, true);
  assert.equal(dropBody.activeParticipantCount, 4);

  // Dropped user cannot view assignments anymore (403)
  const droppedAttempt = await getMyAssignment(
    cognitoEvent(p4, { queryStringParameters: { eventId: created.eventId } })
  );
  assert.equal(droppedAttempt.statusCode, 403);

  // Remaining users never receive dropped p4 as their match
  for (const activeUser of [host, p2, p3, p5]) {
    const res = await getMyAssignment(
      cognitoEvent(activeUser, { queryStringParameters: { eventId: created.eventId } })
    );
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.notEqual(body.recipient.userId, p4.sub);
    assert.notEqual(body.recipient.userId, activeUser.sub);
  }

  // Dropping p5 leaves {host, p2, p3} with mutual restriction host <-> p2, which is mathematically impossible -> 422
  const impossibleDropRes = await handleDropout(
    cognitoEvent(host, {
      body: {
        eventId: created.eventId,
        participantId: p5.sub,
        reason: 'Sick',
        regenerate: true
      }
    })
  );
  assert.equal(impossibleDropRes.statusCode, 422);
  assert.equal(JSON.parse(impossibleDropRes.body).error, 'NO_VALID_ASSIGNMENT');
});

test('validation errors return 400 and impossible restrictions return 422', async () => {
  const repo = createMockRepo();
  const createEvent = createEventMod.createHandler({ repo });
  const joinEvent = joinEventMod.createHandler({ repo });
  const saveRestrictions = saveRestrictionsMod.createHandler({ repo });
  const generateAssignments = generateAssignmentsMod.createHandler({ repo });

  const host = { sub: 'h1', email: 'h1@example.com', name: 'Host' };
  const p2 = { sub: 'u2', email: 'u2@example.com', name: 'User Two' };
  const p3 = { sub: 'u3', email: 'u3@example.com', name: 'User Three' };

  // Bad budget range -> 400
  const badEventRes = await createEvent(
    cognitoEvent(host, {
      body: {
        name: 'Bad Budget Event',
        eventDate: '2026-12-24',
        minBudget: 50,
        maxBudget: 20
      }
    })
  );
  assert.equal(badEventRes.statusCode, 400);

  // Fewer than 3 participants -> 400 with required message
  const twoOnlyEvt = JSON.parse(
    (
      await createEvent(
        cognitoEvent(host, {
          body: {
            name: 'Too Small Event',
            eventDate: '2026-12-24',
            minBudget: 15,
            maxBudget: 30
          }
        })
      )
    ).body
  ).event;
  await joinEvent(cognitoEvent(p2, { body: { inviteCode: twoOnlyEvt.inviteCode } }));
  const tooSmallRes = await generateAssignments(
    cognitoEvent(host, { body: { eventId: twoOnlyEvt.eventId } })
  );
  assert.equal(tooSmallRes.statusCode, 400);
  assert.equal(JSON.parse(tooSmallRes.body).message, 'At least 3 participants are required to start the draw.');

  const created = JSON.parse(
    (
      await createEvent(
        cognitoEvent(host, {
          body: {
            name: 'Constrained Event',
            eventDate: '2026-12-24',
            minBudget: 15,
            maxBudget: 30
          }
        })
      )
    ).body
  ).event;

  await joinEvent(cognitoEvent(p2, { body: { inviteCode: created.inviteCode } }));
  await joinEvent(cognitoEvent(p3, { body: { inviteCode: created.inviteCode } }));

  // Make host unable to gift anyone -> 422 on GenerateAssignments
  await saveRestrictions(
    cognitoEvent(host, {
      body: {
        eventId: created.eventId,
        restrictions: [
          { giverId: host.sub, excludedRecipientId: p2.sub },
          { giverId: host.sub, excludedRecipientId: p3.sub }
        ]
      }
    })
  );

  const genRes = await generateAssignments(
    cognitoEvent(host, { body: { eventId: created.eventId } })
  );
  assert.equal(genRes.statusCode, 422);
  assert.equal(JSON.parse(genRes.body).error, 'NO_VALID_ASSIGNMENT');
});

test('updateEvent enforces organizer ownership, validation rules, and post-draw restrictions', async () => {
  const repo = createMockRepo();
  const createEvent = createEventMod.createHandler({ repo });
  const getEvents = getEventsMod.createHandler({ repo });
  const joinEvent = joinEventMod.createHandler({ repo });
  const updateEvent = updateEventMod.createHandler({ repo });
  const generateAssignments = generateAssignmentsMod.createHandler({ repo });

  const host = { sub: 'sub-host-edit', email: 'host@example.com', name: 'Host' };
  const p2 = { sub: 'sub-p2-edit', email: 'p2@example.com', name: 'P2' };
  const p3 = { sub: 'sub-p3-edit', email: 'p3@example.com', name: 'P3' };
  const outsider = { sub: 'sub-outsider', email: 'outsider@example.com', name: 'Outsider' };

  const created = JSON.parse(
    (
      await createEvent(
        cognitoEvent(host, {
          body: {
            name: 'Holiday Party',
            description: 'Initial description',
            eventDate: '2026-12-10',
            exchangeDate: '2026-12-20',
            minBudget: 15,
            maxBudget: 35,
            maxParticipants: 10,
            location: 'HQ Lobby'
          }
        })
      )
    ).body
  ).event;

  await joinEvent(cognitoEvent(p2, { body: { inviteCode: created.inviteCode } }));
  await joinEvent(cognitoEvent(p3, { body: { inviteCode: created.inviteCode } }));

  // 1. Non-organizer cannot update event (even with valid eventId)
  const forbiddenRes = await updateEvent(
    cognitoEvent(p2, {
      pathParameters: { eventId: created.eventId },
      body: { description: 'Hijacked update' }
    })
  );
  assert.equal(forbiddenRes.statusCode, 403);

  const outsiderRes = await updateEvent(
    cognitoEvent(outsider, {
      pathParameters: { eventId: created.eventId },
      body: { description: 'Outsider update' }
    })
  );
  assert.equal(outsiderRes.statusCode, 403);

  // 2. Validation failures on OPEN event
  const badBudget = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: { minBudget: 50, maxBudget: 25 }
    })
  );
  assert.equal(badBudget.statusCode, 400);

  const badDates = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: { eventDate: '2026-12-25', exchangeDate: '2026-12-20' }
    })
  );
  assert.equal(badDates.statusCode, 400);

  const badCapacity = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: { maxParticipants: 2 } // 3 active participants already joined
    })
  );
  assert.equal(badCapacity.statusCode, 400);

  const emptyName = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: { name: '   ' }
    })
  );
  assert.equal(emptyName.statusCode, 400);

  // 3. Valid full edit on OPEN event preserves identity/inviteCode/participants
  const okOpen = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: {
        name: 'Winter Gala Exchange',
        description: 'Updated description for everyone',
        eventDate: '2026-12-12',
        exchangeDate: '2026-12-24',
        minBudget: 20,
        maxBudget: 45,
        maxParticipants: 8,
        location: 'Grand Hall'
      }
    })
  );
  assert.equal(okOpen.statusCode, 200);
  const updatedEvt = JSON.parse(okOpen.body).event;
  assert.equal(updatedEvt.eventId, created.eventId);
  assert.equal(updatedEvt.organizerId, host.sub);
  assert.equal(updatedEvt.inviteCode, created.inviteCode);
  assert.equal(updatedEvt.participantCount, 3);
  assert.equal(updatedEvt.name, 'Winter Gala Exchange');
  assert.equal(updatedEvt.location, 'Grand Hall');

  // Verify persistence in getEvents
  const listed = JSON.parse((await getEvents(cognitoEvent(host))).body).events;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'Winter Gala Exchange');
  assert.equal(listed[0].maxBudget, 45);

  // 4. Complete the Secret Santa draw -> DRAW_COMPLETED locks matching fields
  const drawRes = await generateAssignments(
    cognitoEvent(host, { body: { eventId: created.eventId } })
  );
  assert.equal(drawRes.statusCode, 200);

  // Restricted field update rejected with 409 EVENT_DRAW_LOCKED
  const lockedNameRes = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: {
        name: 'Renamed After Draw',
        description: 'New description',
        location: 'Grand Hall'
      }
    })
  );
  assert.equal(lockedNameRes.statusCode, 409);
  assert.equal(JSON.parse(lockedNameRes.body).error, 'EVENT_DRAW_LOCKED');

  const lockedCapRes = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: { maxParticipants: 12 }
    })
  );
  assert.equal(lockedCapRes.statusCode, 409);

  // Safe descriptive fields (description & location) still allowed post-draw
  const postDrawSafe = await updateEvent(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      body: {
        name: 'Winter Gala Exchange', // unchanged
        description: 'Meet near the main Christmas tree at 6 PM.',
        location: 'Main Atrium',
        eventDate: '2026-12-12',
        exchangeDate: '2026-12-24',
        minBudget: 20,
        maxBudget: 45,
        maxParticipants: 8
      }
    })
  );
  assert.equal(postDrawSafe.statusCode, 200);
  const postEvt = JSON.parse(postDrawSafe.body).event;
  assert.equal(postEvt.description, 'Meet near the main Christmas tree at 6 PM.');
  assert.equal(postEvt.location, 'Main Atrium');
  assert.equal(postEvt.status, 'DRAW_COMPLETED');
});

test('saveRestrictions expands mutual exclusions, getRestrictions enforces organizer access, and dropout supports regenerate=false', async () => {
  const repo = createMockRepo();
  const createEvent = createEventMod.createHandler({ repo });
  const joinEvent = joinEventMod.createHandler({ repo });
  const getRestrictions = getRestrictionsMod.createHandler({ repo });
  const saveRestrictions = saveRestrictionsMod.createHandler({ repo });
  const generateAssignments = generateAssignmentsMod.createHandler({ repo });
  const handleDropout = handleDropoutMod.createHandler({ repo });

  const host = { sub: 'sub-h-rest', email: 'h@example.com', name: 'Host' };
  const p2 = { sub: 'sub-p2-rest', email: 'p2@example.com', name: 'P2' };
  const p3 = { sub: 'sub-p3-rest', email: 'p3@example.com', name: 'P3' };
  const p4 = { sub: 'sub-p4-rest', email: 'p4@example.com', name: 'P4' };

  const evt = JSON.parse(
    (
      await createEvent(
        cognitoEvent(host, {
          body: {
            name: 'Mutual Rules Party',
            eventDate: '2026-12-24',
            exchangeDate: '2026-12-25',
            minBudget: 15,
            maxBudget: 35,
            maxParticipants: 6
          }
        })
      )
    ).body
  ).event;

  await joinEvent(cognitoEvent(p2, { body: { inviteCode: evt.inviteCode } }));
  await joinEvent(cognitoEvent(p3, { body: { inviteCode: evt.inviteCode } }));
  await joinEvent(cognitoEvent(p4, { body: { inviteCode: evt.inviteCode } }));

  // Missing eventId -> 400; non-existent event -> 404
  const badGet = await getRestrictions(cognitoEvent(host, { queryStringParameters: {} }));
  assert.equal(badGet.statusCode, 400);
  const missingGet = await getRestrictions(
    cognitoEvent(host, { queryStringParameters: { eventId: 'evt-does-not-exist' } })
  );
  assert.equal(missingGet.statusCode, 404);

  // Initially empty restrictions list for organizer
  const emptyGet = await getRestrictions(
    cognitoEvent(host, { queryStringParameters: { eventId: evt.eventId } })
  );
  assert.equal(emptyGet.statusCode, 200);
  assert.deepEqual(JSON.parse(emptyGet.body), { eventId: evt.eventId, restrictions: [] });

  // Non-organizer rejected on getRestrictions, saveRestrictions, and handleParticipantDropout -> 403
  const nonOrgGetRest = await getRestrictions(
    cognitoEvent(p2, { queryStringParameters: { eventId: evt.eventId } })
  );
  assert.equal(nonOrgGetRest.statusCode, 403);

  const nonOrgRest = await saveRestrictions(
    cognitoEvent(p2, {
      body: {
        eventId: evt.eventId,
        restrictions: [{ giverId: host.sub, excludedRecipientId: p2.sub, mutual: true }]
      }
    })
  );
  assert.equal(nonOrgRest.statusCode, 403);

  const nonOrgDrop = await handleDropout(
    cognitoEvent(p2, { body: { eventId: evt.eventId, participantId: p3.sub } })
  );
  assert.equal(nonOrgDrop.statusCode, 403);

  // Self-exclusion rejected -> 400
  const selfRes = await saveRestrictions(
    cognitoEvent(host, {
      body: {
        eventId: evt.eventId,
        restrictions: [{ giverId: p2.sub, excludedRecipientId: p2.sub }]
      }
    })
  );
  assert.equal(selfRes.statusCode, 400);

  // Mutual exclusion expands into 2 directional entries and is retrieved via getRestrictions
  const mutualRes = await saveRestrictions(
    cognitoEvent(host, {
      body: {
        eventId: evt.eventId,
        restrictions: [{ giverId: host.sub, excludedRecipientId: p2.sub, mutual: true }]
      }
    })
  );
  assert.equal(mutualRes.statusCode, 200);
  assert.equal(JSON.parse(mutualRes.body).restrictionCount, 2);

  const retrievedAfterSave = await getRestrictions(
    cognitoEvent(host, { queryStringParameters: { eventId: evt.eventId } })
  );
  assert.equal(retrievedAfterSave.statusCode, 200);
  const retrievedList = JSON.parse(retrievedAfterSave.body).restrictions;
  assert.equal(retrievedList.length, 2);
  assert.ok(retrievedList.some((r) => r.giverId === host.sub && r.excludedRecipientId === p2.sub));
  assert.ok(retrievedList.some((r) => r.giverId === p2.sub && r.excludedRecipientId === host.sub));

  // Generate assignments, then drop p4 with regenerate=false -> clears assignments and resets to OPEN
  const genRes = await generateAssignments(cognitoEvent(host, { body: { eventId: evt.eventId } }));
  assert.equal(genRes.statusCode, 200);

  const dropManual = await handleDropout(
    cognitoEvent(host, {
      body: {
        eventId: evt.eventId,
        participantId: p4.sub,
        reason: 'Opted out',
        regenerate: false
      }
    })
  );
  assert.equal(dropManual.statusCode, 200);
  const dropBody = JSON.parse(dropManual.body);
  assert.equal(dropBody.regenerated, false);
  assert.equal(dropBody.activeParticipantCount, 3);
  const reloadedEvt = await repo.getEventById(evt.eventId);
  assert.equal(reloadedEvt.status, 'OPEN');
});

test('getMyAssignment and cognitoAuth resolve display names instead of raw UUIDs and merge profile gift preferences', async () => {
  const { authenticateRequest } = require('../src/auth/cognitoAuth');
  const getMyAssignmentMod = require('../src/handlers/getMyAssignment');
  const updateProfileMod = require('../src/handlers/updateProfile');

  // 1. Cognito ID token with UUID cognito:username never surfaces UUID as caller.name
  const uuidUserSub = 'aoac20dc-a091-70b5-c9f0-0d14e731fd87';
  const callerFromUuidClaims = await authenticateRequest({
    requestContext: {
      authorizer: {
        jwt: {
          claims: {
            sub: uuidUserSub,
            'cognito:username': uuidUserSub,
            email: 'priya.patel@example.com'
          }
        }
      }
    }
  });
  assert.notEqual(callerFromUuidClaims.name, uuidUserSub);
  assert.equal(callerFromUuidClaims.name, 'Priya Patel');

  // 2. When participant record stored a UUID as name, getMyAssignment resolves profile fullName & preferences (never exposes email)
  const repo = createMockRepo();
  const createEvent = createEventMod.createHandler({ repo });
  const joinEvent = joinEventMod.createHandler({ repo });
  const generateAssignments = generateAssignmentsMod.createHandler({ repo });
  const getMyAssignment = getMyAssignmentMod.createHandler({ repo });
  const updateProfile = updateProfileMod.createHandler({ repo });

  const host = { sub: '11111111-1111-4111-8111-111111111111', email: 'host@example.com', name: 'Host Name' };
  const p2 = { sub: uuidUserSub, email: 'priya.patel@example.com', name: 'Priya Patel' };
  const p3 = { sub: '33333333-3333-4333-8333-333333333333', email: 'sam@example.com', name: 'Sam' };

  const created = JSON.parse(
    (
      await createEvent(
        cognitoEvent(host, {
          body: {
            name: 'Name Fix Party',
            eventDate: '2026-12-24',
            exchangeDate: '2026-12-25',
            minBudget: 15,
            maxBudget: 35,
            maxParticipants: 5
          }
        })
      )
    ).body
  ).event;

  await joinEvent(cognitoEvent(p2, { body: { inviteCode: created.inviteCode } }));
  await joinEvent(cognitoEvent(p3, { body: { inviteCode: created.inviteCode } }));

  // Simulate legacy participant row whose stored `name` was the Cognito UUID
  await repo.addParticipant({
    eventId: created.eventId,
    userId: uuidUserSub,
    name: uuidUserSub,
    email: 'priya.patel@example.com',
    role: 'PARTICIPANT',
    status: 'ACTIVE'
  });

  // Update p2's profile with display name & gift preferences
  const profRes = await updateProfile(
    cognitoEvent(p2, {
      body: {
        fullName: 'Priya Sharma',
        preferences: {
          favoriteColors: 'Emerald & Gold',
          hobbies: 'Watercolor painting',
          giftStyle: 'Creative & cozy',
          avoidances: 'Peanuts'
        }
      }
    })
  );
  assert.equal(profRes.statusCode, 200);

  await generateAssignments(cognitoEvent(host, { body: { eventId: created.eventId } }));

  // Check whoever drew p2 receives "Priya Sharma" + her profile preferences (no UUID, no email)
  for (const giver of [host, p3]) {
    const matchRes = await getMyAssignment(
      cognitoEvent(giver, { queryStringParameters: { eventId: created.eventId } })
    );
    assert.equal(matchRes.statusCode, 200);
    const body = JSON.parse(matchRes.body);
    if (body.recipient.userId === uuidUserSub) {
      assert.equal(body.recipient.fullName, 'Priya Sharma');
      assert.equal(body.recipient.initials, 'PS');
      assert.equal(body.recipient.email, undefined);
      assert.deepEqual(body.recipient.preferences, {
        favoriteColors: 'Emerald & Gold',
        hobbies: 'Watercolor painting',
        giftStyle: 'Creative & cozy',
        avoidances: 'Peanuts'
      });
    }
  }

  // Fallback when recipient only has a UUID name and no profile
  await repo.replaceAssignments(created.eventId, [
    { giverId: host.sub, recipientId: '99999999-9999-4999-8999-999999999999' }
  ]);
  await repo.addParticipant({
    eventId: created.eventId,
    userId: '99999999-9999-4999-8999-999999999999',
    name: '99999999-9999-4999-8999-999999999999',
    role: 'PARTICIPANT',
    status: 'ACTIVE'
  });
  const fallbackMatch = await getMyAssignment(
    cognitoEvent(host, { queryStringParameters: { eventId: created.eventId } })
  );
  assert.equal(fallbackMatch.statusCode, 200);
  const fallbackRecipient = JSON.parse(fallbackMatch.body).recipient;
  assert.equal(fallbackRecipient.fullName, 'Assigned Participant');
});
