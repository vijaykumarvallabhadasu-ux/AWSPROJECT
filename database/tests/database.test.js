'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  MOCK_SDK_COMMANDS,
  createMockDynamoClient,
  createDatabaseRepository,
  getTableConfig
} = require('../src');
const { buildTableDefinitions } = require('../scripts/createTables');

// Member 3's actual Lambda handlers (imported read-only for integration verification)
const createEventMod = require('../../backend/src/handlers/createEvent');
const getEventsMod = require('../../backend/src/handlers/getEvents');
const joinEventMod = require('../../backend/src/handlers/joinEvent');
const getParticipantsMod = require('../../backend/src/handlers/getParticipants');
const saveWishlistMod = require('../../backend/src/handlers/saveWishlist');
const getWishlistMod = require('../../backend/src/handlers/getWishlist');
const saveRestrictionsMod = require('../../backend/src/handlers/saveRestrictions');
const generateAssignmentsMod = require('../../backend/src/handlers/generateAssignments');
const getMyAssignmentMod = require('../../backend/src/handlers/getMyAssignment');
const handleDropoutMod = require('../../backend/src/handlers/handleParticipantDropout');

function cognitoEvent(user, { body, pathParameters, queryStringParameters } = {}) {
  return {
    requestContext: {
      authorizer: {
        jwt: {
          claims: user ? { sub: user.sub, email: user.email, name: user.name } : null
        }
      }
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    pathParameters,
    queryStringParameters
  };
}

function createRepoWithMock() {
  const docClient = createMockDynamoClient();
  const repo = createDatabaseRepository({ docClient, sdk: MOCK_SDK_COMMANDS });
  return { docClient, repo };
}

test('table definitions and sample records align with Member 3 key & attribute conventions', () => {
  const cfg = getTableConfig();
  const defs = buildTableDefinitions(cfg);
  assert.equal(defs.length, 5);
  assert.deepEqual(
    defs.map((d) => d.TableName),
    [
      'SecretSantaEvents',
      'SecretSantaParticipants',
      'SecretSantaWishlists',
      'SecretSantaRestrictions',
      'SecretSantaAssignments'
    ]
  );

  const samplePath = path.join(__dirname, '../data/sampleRecords.json');
  const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
  const realEvents = sample.SecretSantaEvents.filter((e) => !String(e.eventId).startsWith('INVITE#'));
  assert.equal(realEvents.length, 2);
  assert.ok(sample.SecretSantaParticipants.length >= 6);
  assert.ok(sample.SecretSantaWishlists.some((w) => w.giftId === '__PREFERENCES__'));
  assert.ok(sample.SecretSantaRestrictions.length >= 2);
  assert.equal(sample.SecretSantaAssignments.length, 5);
});

test('repository supports event creation, unique invite codes, capacity limits, and DROPPED rejoin', async () => {
  const { repo } = createRepoWithMock();

  // 1. Create event + host participant
  const evt = await repo.createEvent({
    eventId: 'evt-1',
    name: 'Winter Office Exchange',
    eventDate: '2026-12-22',
    exchangeDate: '2026-12-22',
    minBudget: 20,
    maxBudget: 35,
    maxParticipants: 3,
    organizerId: 'sub-alex',
    organizerName: 'Alex Winter',
    inviteCode: 'SANTA26',
    status: 'OPEN'
  });
  assert.equal(evt.participantCount, 0);

  await repo.addParticipant({
    eventId: 'evt-1',
    userId: 'sub-alex',
    name: 'Alex Winter',
    email: 'alex@example.com',
    role: 'HOST',
    status: 'ACTIVE'
  });

  // Duplicate invite code is rejected via conditional sentinel lock
  await assert.rejects(
    () =>
      repo.createEvent({
        eventId: 'evt-2',
        name: 'Duplicate Code Event',
        eventDate: '2026-12-25',
        maxParticipants: 5,
        organizerId: 'sub-elena',
        organizerName: 'Elena Green',
        inviteCode: 'SANTA26',
        status: 'OPEN'
      }),
    (err) => err.name === 'DuplicateInviteCodeError' && err.statusCode === 409
  );

  // Join two participants (reaching capacity maxParticipants = 3)
  await repo.addParticipant({
    eventId: 'evt-1',
    userId: 'sub-elena',
    name: 'Elena Green',
    email: 'elena@example.com',
    role: 'PARTICIPANT',
    status: 'ACTIVE'
  });
  await repo.addParticipant({
    eventId: 'evt-1',
    userId: 'sub-noah',
    name: 'Noah Holly',
    email: 'noah@example.com',
    role: 'PARTICIPANT',
    status: 'ACTIVE'
  });

  const afterJoins = await repo.getEventById('evt-1');
  assert.equal(afterJoins.participantCount, 3);

  // Duplicate active join rejected
  await assert.rejects(
    () =>
      repo.addParticipant({
        eventId: 'evt-1',
        userId: 'sub-elena',
        name: 'Elena Green',
        email: 'elena@example.com',
        role: 'PARTICIPANT',
        status: 'ACTIVE'
      }),
    (err) => err.name === 'AlreadyJoinedError' && err.statusCode === 409
  );

  // 4th participant rejected by transactional capacity check
  await assert.rejects(
    () =>
      repo.addParticipant({
        eventId: 'evt-1',
        userId: 'sub-maya',
        name: 'Maya Frost',
        email: 'maya@example.com',
        role: 'PARTICIPANT',
        status: 'ACTIVE'
      }),
    (err) => err.name === 'EventCapacityOrStatusError' && err.statusCode === 409
  );

  // Host & participant both appear via UserEventsIndex
  const alexMemberships = await repo.listUserMemberships('sub-alex');
  assert.equal(alexMemberships.length, 1);
  assert.equal(alexMemberships[0].role, 'HOST');

  // Drop sub-noah -> participantCount decrements to 2, allowing rejoin
  const dropped = await repo.markParticipantDropped('evt-1', 'sub-noah', 'Travel');
  assert.equal(dropped.status, 'DROPPED');
  assert.equal((await repo.getEventById('evt-1')).participantCount, 2);

  // Rejoin sub-noah succeeds without creating duplicate active rows
  await repo.addParticipant({
    eventId: 'evt-1',
    userId: 'sub-noah',
    name: 'Noah Holly',
    email: 'noah@example.com',
    role: 'PARTICIPANT',
    status: 'ACTIVE'
  });
  const activeMembers = await repo.listEventParticipants('evt-1');
  assert.equal(activeMembers.length, 3);
  assert.equal((await repo.getEventById('evt-1')).participantCount, 3);
});

test('wishlists, restrictions, assignment validation, and GetItem-only isolation work properly', async () => {
  const { docClient, repo } = createRepoWithMock();

  await repo.createEvent({
    eventId: 'evt-sec',
    name: 'Security Check Event',
    eventDate: '2026-12-23',
    maxParticipants: 5,
    organizerId: 'u1',
    organizerName: 'User 1',
    inviteCode: 'SEC26',
    status: 'OPEN'
  });

  // Save & retrieve event-scoped wishlist with __PREFERENCES__
  await repo.saveWishlist(
    'evt-sec',
    'u2',
    [
      {
        giftId: 'g-1',
        name: 'Coffee Dripper',
        description: 'Ceramic green',
        category: 'Home & Kitchen',
        estimatedPrice: 28
      }
    ],
    { favoriteColors: 'Forest Green', avoidances: 'No hazelnuts' }
  );
  const wl = await repo.getWishlist('evt-sec', 'u2');
  assert.equal(wl.items.length, 1);
  assert.equal(wl.items[0].name, 'Coffee Dripper');
  assert.equal(wl.preferences.avoidances, 'No hazelnuts');

  // Self-restriction rejected
  await assert.rejects(
    () => repo.saveRestrictions('evt-sec', [{ giverId: 'u1', excludedRecipientId: 'u1' }]),
    (err) => err.name === 'InvalidRestrictionError'
  );

  // Save mutual restrictions (deduplicated)
  await repo.saveRestrictions('evt-sec', [
    { giverId: 'u1', excludedRecipientId: 'u2' },
    { giverId: 'u1', excludedRecipientId: 'u2' }
  ]);
  const savedRestrictions = await repo.listRestrictions('evt-sec');
  assert.equal(savedRestrictions.length, 1);

  // Restriction violation rejected by replaceAssignments
  await assert.rejects(
    () =>
      repo.replaceAssignments('evt-sec', [
        { giverId: 'u1', recipientId: 'u2' },
        { giverId: 'u2', recipientId: 'u1' }
      ]),
    (err) => err.name === 'RestrictionViolationError'
  );

  // Self-assignment rejected
  await assert.rejects(
    () => repo.replaceAssignments('evt-sec', [{ giverId: 'u1', recipientId: 'u1' }]),
    (err) => err.name === 'SelfAssignmentError'
  );

  // Valid 3-person derangement succeeds
  await repo.replaceAssignments('evt-sec', [
    { giverId: 'u1', recipientId: 'u3' },
    { giverId: 'u2', recipientId: 'u1' },
    { giverId: 'u3', recipientId: 'u2' }
  ]);

  // Verify getAssignmentForGiver executes strictly GetCommand on SecretSantaAssignments
  docClient.clearCommandLog();
  const match = await repo.getAssignmentForGiver('evt-sec', 'u1');
  assert.equal(match.recipientId, 'u3');

  const log = docClient.getCommandLog();
  assert.equal(log.length, 1);
  assert.equal(log[0].type, 'Get');
  assert.equal(log[0].TableName, 'SecretSantaAssignments');
});

test('Member 3 Lambda handlers run end-to-end against Member 4 database repository', async () => {
  const { repo } = createRepoWithMock();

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

  const host = { sub: 'sub-alex-001', email: 'alex@example.com', name: 'Alex Winter' };
  const p2 = { sub: 'sub-elena-002', email: 'elena@example.com', name: 'Elena Green' };
  const p3 = { sub: 'sub-noah-003', email: 'noah@example.com', name: 'Noah Holly' };
  const p4 = { sub: 'sub-maya-004', email: 'maya@example.com', name: 'Maya Frost' };
  const p5 = { sub: 'sub-liam-005', email: 'liam@example.com', name: 'Liam Pine' };

  const cRes = await createEvent(
    cognitoEvent(host, {
      body: {
        name: 'Winter Office Exchange',
        description: 'Holiday swap',
        eventDate: '2026-12-22',
        exchangeDate: '2026-12-22',
        minBudget: 20,
        maxBudget: 35,
        maxParticipants: 6,
        location: 'Main Lounge'
      }
    })
  );
  assert.equal(cRes.statusCode, 201);
  const created = JSON.parse(cRes.body).event;

  for (const user of [p2, p3, p4, p5]) {
    const jRes = await joinEvent(cognitoEvent(user, { body: { inviteCode: created.inviteCode } }));
    assert.equal(jRes.statusCode, 200);
  }

  // Host & participant see event via UserEventsIndex
  const hostEvents = JSON.parse((await getEvents(cognitoEvent(host))).body).events;
  assert.equal(hostEvents.length, 1);
  assert.equal(hostEvents[0].role, 'HOST');

  const parts = JSON.parse(
    (await getParticipants(cognitoEvent(p2, { pathParameters: { eventId: created.eventId } }))).body
  ).participants;
  assert.equal(parts.length, 5);

  for (const user of [host, p2, p3, p4, p5]) {
    const wRes = await saveWishlist(
      cognitoEvent(user, {
        body: {
          eventId: created.eventId,
          items: [
            {
              name: `${user.name} Gift`,
              description: 'Festive item',
              category: 'Cozy & Apparel',
              estimatedPrice: 25
            }
          ],
          preferences: { favoriteColors: 'Forest Green' }
        }
      })
    );
    assert.equal(wRes.statusCode, 200);
  }

  // Save mutual restriction host <-> p2
  const rRes = await saveRestrictions(
    cognitoEvent(host, {
      body: {
        eventId: created.eventId,
        restrictions: [{ giverId: host.sub, excludedRecipientId: p2.sub, mutual: true }]
      }
    })
  );
  assert.equal(rRes.statusCode, 200);

  // Generate assignments
  const gRes = await generateAssignments(cognitoEvent(host, { body: { eventId: created.eventId } }));
  assert.equal(gRes.statusCode, 200);

  // Retrieve authorized assignment & recipient wishlist
  const myAssign = JSON.parse(
    (await getMyAssignment(cognitoEvent(host, { queryStringParameters: { eventId: created.eventId } }))).body
  );
  assert.notEqual(myAssign.recipient.userId, host.sub);
  assert.notEqual(myAssign.recipient.userId, p2.sub);

  const recWishRes = await getWishlist(
    cognitoEvent(host, {
      pathParameters: { eventId: created.eventId },
      queryStringParameters: { targetUserId: myAssign.recipient.userId }
    })
  );
  assert.equal(recWishRes.statusCode, 200);

  // Handle dropout (p4 drops out -> regenerates for remaining 4)
  const dropRes = await handleDropout(
    cognitoEvent(host, {
      body: { eventId: created.eventId, participantId: p4.sub, reason: 'Sick', regenerate: true }
    })
  );
  assert.equal(dropRes.statusCode, 200);
  assert.equal(JSON.parse(dropRes.body).activeParticipantCount, 4);

  // Old assignment for dropped p4 must not remain active after redraw
  const droppedGiverAssign = await repo.getAssignmentForGiver(created.eventId, p4.sub);
  assert.equal(droppedGiverAssign, null);
});

test('concurrent joins respect capacity, sentinel locks stay hidden, and >100-item replacements avoid transaction limit', async () => {
  const { docClient, repo } = createRepoWithMock();

  await repo.createEvent({
    eventId: 'evt-cap',
    name: 'Capacity Race Test',
    eventDate: '2026-12-25',
    maxParticipants: 2,
    organizerId: 'host-1',
    organizerName: 'Host One',
    inviteCode: 'CAP26',
    status: 'OPEN'
  });
  await repo.addParticipant({
    eventId: 'evt-cap',
    userId: 'host-1',
    name: 'Host One',
    email: 'host1@example.com',
    role: 'HOST',
    status: 'ACTIVE'
  });

  // Sentinel record must not be returned by getEventById or InviteCodeIndex
  assert.equal(await repo.getEventById('INVITE#CAP26'), null);
  const byCode = await repo.getEventByInviteCode('CAP26');
  assert.equal(byCode.eventId, 'evt-cap');

  // Fire 3 concurrent joins when only 1 seat remains (maxParticipants = 2, current = 1)
  const results = await Promise.allSettled([
    repo.addParticipant({
      eventId: 'evt-cap',
      userId: 'u-a',
      name: 'User A',
      email: 'a@example.com',
      role: 'PARTICIPANT',
      status: 'ACTIVE'
    }),
    repo.addParticipant({
      eventId: 'evt-cap',
      userId: 'u-b',
      name: 'User B',
      email: 'b@example.com',
      role: 'PARTICIPANT',
      status: 'ACTIVE'
    }),
    repo.addParticipant({
      eventId: 'evt-cap',
      userId: 'u-c',
      name: 'User C',
      email: 'c@example.com',
      role: 'PARTICIPANT',
      status: 'ACTIVE'
    })
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 2);
  assert.equal((await repo.getEventById('evt-cap')).participantCount, 2);

  // Test >100-op assignment replacement respects DynamoDB's 100-item TransactWrite limit
  const initial110 = [];
  for (let i = 0; i < 110; i += 1) {
    initial110.push({
      giverId: `g-${i}`,
      recipientId: `g-${(i + 1) % 110}`
    });
  }
  docClient.clearCommandLog();
  await repo.replaceAssignments('evt-cap', initial110);

  // Redraw with 105 participants (dropping g-105..g-109) -> >100 operations
  const next105 = [];
  for (let i = 0; i < 105; i += 1) {
    next105.push({
      giverId: `g-${i}`,
      recipientId: `g-${(i + 1) % 105}`
    });
  }
  await repo.replaceAssignments('evt-cap', next105);

  // Dropped g-109 assignment is deleted and no stale records remain
  assert.equal(await repo.getAssignmentForGiver('evt-cap', 'g-109'), null);
  assert.equal((await repo.getAssignmentForGiver('evt-cap', 'g-104')).recipientId, 'g-0');
});
