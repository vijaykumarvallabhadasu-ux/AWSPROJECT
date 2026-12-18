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

  // 7. GenerateAssignments (returns summary only, never exposes pairings)
  const genRes = await generateAssignments(
    cognitoEvent(host, { body: { eventId: created.eventId } })
  );
  assert.equal(genRes.statusCode, 200);
  const genBody = JSON.parse(genRes.body);
  assert.equal(genBody.status, 'ASSIGNED');
  assert.equal(genBody.participantCount, 5);
  assert.equal(genBody.assignments, undefined);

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
