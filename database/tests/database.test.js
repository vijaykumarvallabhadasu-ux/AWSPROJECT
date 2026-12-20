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
  assert.equal(defs.length, 6);
  assert.deepEqual(
    defs.map((d) => d.TableName),
    [
      'SecretSantaEvents',
      'SecretSantaParticipants',
      'SecretSantaWishlists',
      'SecretSantaRestrictions',
      'SecretSantaAssignments',
      'SecretSantaProfiles'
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

test('addParticipant fails closed when TransactWriteCommand is missing or participantCount is absent', async () => {
  const docClient = createMockDynamoClient();
  const { TransactWriteCommand: _omitted, ...sdkWithoutTx } = MOCK_SDK_COMMANDS;
  const repoWithoutTx = createDatabaseRepository({ docClient, sdk: sdkWithoutTx });

  await repoWithoutTx.createEvent({
    eventId: 'evt-notx',
    name: 'No Transaction Test',
    eventDate: '2026-12-25',
    maxParticipants: 5,
    organizerId: 'host-1',
    organizerName: 'Host One',
    inviteCode: 'NOTX26',
    status: 'OPEN'
  });

  await assert.rejects(
    () =>
      repoWithoutTx.addParticipant({
        eventId: 'evt-notx',
        userId: 'u-1',
        name: 'User One',
        email: 'u1@example.com',
        role: 'PARTICIPANT',
        status: 'ACTIVE'
      }),
    (err) =>
      err.name === 'MissingTransactionSupportError' &&
      err.statusCode === 500 &&
      /TransactWriteCommand/i.test(err.message)
  );
  assert.equal(await repoWithoutTx.getParticipant('evt-notx', 'u-1'), null);

  // Also verify an event record lacking participantCount does not bypass capacity checks
  const { PutCommand } = MOCK_SDK_COMMANDS;
  const rawMock = createMockDynamoClient();
  const repoWithTx = createDatabaseRepository({ docClient: rawMock, sdk: MOCK_SDK_COMMANDS });
  await rawMock.send(
    new PutCommand({
      TableName: 'SecretSantaEvents',
      Item: {
        eventId: 'evt-nocount',
        name: 'Missing Count Event',
        maxParticipants: 2,
        status: 'OPEN'
      }
    })
  );

  await assert.rejects(
    () =>
      repoWithTx.addParticipant({
        eventId: 'evt-nocount',
        userId: 'u-2',
        name: 'User Two',
        email: 'u2@example.com',
        role: 'PARTICIPANT',
        status: 'ACTIVE'
      }),
    (err) => err.name === 'EventCapacityOrStatusError' && err.statusCode === 409
  );
});

test('BatchWrite retries unprocessed items with exponential backoff and throws after retry limit', async () => {
  const docClient = createMockDynamoClient();
  const repo = createDatabaseRepository({
    docClient,
    sdk: MOCK_SDK_COMMANDS,
    batchWriteMaxAttempts: 4,
    batchWriteBaseDelayMs: 5
  });

  await repo.createEvent({
    eventId: 'evt-bw',
    name: 'BatchWrite Retry Event',
    eventDate: '2026-12-25',
    maxParticipants: 200,
    organizerId: 'host-bw',
    organizerName: 'Host BW',
    inviteCode: 'BW26',
    status: 'OPEN'
  });

  // Build 105 assignments (> 100 so BatchWrite path is used)
  const assignments = [];
  for (let i = 0; i < 105; i += 1) {
    assignments.push({
      giverId: `bw-g-${i}`,
      recipientId: `bw-g-${(i + 1) % 105}`
    });
  }

  // First BatchWrite chunk leaves 3 items unprocessed; second call (retry of 3 items) leaves 1;
  // third call succeeds, and remaining chunks succeed normally.
  docClient.clearCommandLog();
  docClient.queueBatchUnprocessedBehavior([3, 1]);
  const writtenCount = await repo.replaceAssignments('evt-bw', assignments);
  assert.equal(writtenCount, 105);

  const batchCalls = docClient.getCommandLog().filter((entry) => entry.type === 'BatchWrite');
  // 105 items = 5 chunks (25, 25, 25, 25, 5) + 2 retries for chunk 1 = 7 BatchWrite calls
  assert.equal(batchCalls.length, 7);
  assert.equal((await repo.getAssignmentForGiver('evt-bw', 'bw-g-24')).recipientId, 'bw-g-25');
  assert.equal((await repo.getAssignmentForGiver('evt-bw', 'bw-g-104')).recipientId, 'bw-g-0');

  // Exhaust retry limit: leave 2 items unprocessed across all 4 attempts
  docClient.clearCommandLog();
  docClient.queueBatchUnprocessedBehavior([2, 2, 2, 2]);
  await assert.rejects(
    () => repo.replaceAssignments('evt-bw', assignments),
    (err) =>
      err.name === 'BatchWriteUnprocessedItemsError' &&
      err.statusCode === 500 &&
      /unprocessed item/i.test(err.message) &&
      Array.isArray(err.unprocessedItems.SecretSantaAssignments) &&
      err.unprocessedItems.SecretSantaAssignments.length === 2
  );

  const failedBatchCalls = docClient.getCommandLog().filter((entry) => entry.type === 'BatchWrite');
  assert.equal(failedBatchCalls.length, 4);
});

test('repository supports item-level wishlist update/delete and isolated user profile persistence', async () => {
  const { repo } = createRepoWithMock();

  await repo.createEvent({
    eventId: 'evt-wl-1',
    name: 'Wishlist Scoping Event',
    eventDate: '2026-12-24',
    maxParticipants: 5,
    organizerId: 'user-a',
    organizerName: 'User A',
    inviteCode: 'WL26A',
    status: 'OPEN'
  });

  const saved = await repo.saveWishlist(
    'evt-wl-1',
    'user-a',
    [
      {
        name: 'Board Game',
        description: 'Cooperative strategy game',
        category: 'Games & Hobbies',
        estimatedPrice: 35,
        productLink: 'https://example.com/game'
      }
    ],
    { favoriteColors: 'Emerald' }
  );
  assert.equal(saved.items.length, 1);
  const giftId = saved.items[0].giftId;
  assert.ok(giftId);

  // Saving new items without preferences preserves existing __PREFERENCES__
  const resaved = await repo.saveWishlist('evt-wl-1', 'user-a', [
    ...saved.items,
    {
      name: 'Tea Kettle',
      description: 'Stainless steel kettle',
      category: 'Home & Kitchen',
      estimatedPrice: 40
    }
  ]);
  assert.equal(resaved.items.length, 2);
  assert.equal(resaved.preferences.favoriteColors, 'Emerald');

  // Update item strictly for (evt-wl-1, user-a, giftId)
  const updated = await repo.updateWishlistItem('evt-wl-1', 'user-a', giftId, {
    name: 'Deluxe Board Game',
    description: 'Updated expansion edition',
    category: 'Games & Hobbies',
    estimatedPrice: 42,
    productLink: 'https://example.com/deluxe-game'
  });
  assert.equal(updated.name, 'Deluxe Board Game');
  assert.equal(updated.estimatedPrice, 42);

  // Another user cannot update or delete user-a's item
  await assert.rejects(
    () =>
      repo.updateWishlistItem('evt-wl-1', 'user-b', giftId, {
        name: 'Hijacked',
        description: 'Should fail',
        category: 'Other',
        estimatedPrice: 10
      }),
    (err) => err.name === 'WishlistItemNotFoundError' && err.statusCode === 404
  );
  await assert.rejects(
    () => repo.deleteWishlistItem('evt-wl-1', 'user-b', giftId),
    (err) => err.name === 'WishlistItemNotFoundError' && err.statusCode === 404
  );

  // Delete item for user-a
  await repo.deleteWishlistItem('evt-wl-1', 'user-a', giftId);
  const afterDelete = await repo.getWishlist('evt-wl-1', 'user-a');
  assert.equal(afterDelete.items.length, 1);
  assert.equal(afterDelete.items[0].name, 'Tea Kettle');

  // Profile persistence and user isolation
  assert.equal(await repo.getUserProfile('user-a'), null);
  const pA1 = await repo.upsertUserProfile('user-a', {
    fullName: 'Alice Snow',
    phone: '+1 555 111 2222',
    emailNotifications: false,
    privacyMode: true,
    preferences: {
      favoriteColors: 'Forest Green',
      hobbies: 'Ceramics',
      giftStyle: 'Handmade',
      avoidances: 'Wool'
    }
  });
  assert.equal(pA1.fullName, 'Alice Snow');
  assert.equal(pA1.emailNotifications, false);
  assert.equal(pA1.preferences.favoriteColors, 'Forest Green');

  await repo.upsertUserProfile('user-b', {
    fullName: 'Bob Pine',
    phone: '+1 555 333 4444',
    emailNotifications: true,
    privacyMode: false
  });

  const fetchedA = await repo.getUserProfile('user-a');
  const fetchedB = await repo.getUserProfile('user-b');
  assert.equal(fetchedA.fullName, 'Alice Snow');
  assert.deepEqual(fetchedA.preferences, {
    favoriteColors: 'Forest Green',
    hobbies: 'Ceramics',
    giftStyle: 'Handmade',
    avoidances: 'Wool'
  });
  assert.equal(fetchedB.fullName, 'Bob Pine');
  assert.deepEqual(fetchedB.preferences, {
    favoriteColors: '',
    hobbies: '',
    giftStyle: '',
    avoidances: ''
  });

  // Event partial update preserves identity/ownership/inviteCode/status while updating allowed fields
  const editedEvt = await repo.updateEvent('evt-wl-1', {
    name: 'Wishlist Test Event Updated',
    description: 'Updated gathering details',
    location: 'Fireplace Lounge',
    organizerId: 'hijacked-org',
    inviteCode: 'HACKED99',
    status: 'HACKED'
  });
  assert.equal(editedEvt.name, 'Wishlist Test Event Updated');
  assert.equal(editedEvt.description, 'Updated gathering details');
  assert.equal(editedEvt.location, 'Fireplace Lounge');
  assert.equal(editedEvt.organizerId, 'user-a');
  assert.equal(editedEvt.status, 'OPEN');
  assert.equal(await repo.updateEvent('INVITE#ABCD', { name: 'Bad' }), null);
});
