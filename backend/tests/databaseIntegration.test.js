
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createDynamoRepository } = require('../src/db/repositories');
const {
  MOCK_SDK_COMMANDS,
  createMockDynamoClient
} = require('../../database/src/clients/mockDynamoClient');

const createEventMod = require('../src/handlers/createEvent');
const joinEventMod = require('../src/handlers/joinEvent');
const getEventsMod = require('../src/handlers/getEvents');
const generateAssignmentsMod = require('../src/handlers/generateAssignments');
const getMyAssignmentMod = require('../src/handlers/getMyAssignment');

function cognitoEvent(user, { body, queryStringParameters } = {}) {
  return {
    requestContext: {
      authorizer: {
        jwt: {
          claims: user ? { sub: user.sub, email: user.email, name: user.name } : null
        }
      }
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    queryStringParameters
  };
}

test('createDynamoRepository wires Member 4 database implementation into Lambda handlers', async () => {
  const docClient = createMockDynamoClient();
  const repo = createDynamoRepository({ docClient, sdk: MOCK_SDK_COMMANDS });

  const createEvent = createEventMod.createHandler({ repo });
  const joinEvent = joinEventMod.createHandler({ repo });
  const getEvents = getEventsMod.createHandler({ repo });
  const generateAssignments = generateAssignmentsMod.createHandler({ repo });
  const getMyAssignment = getMyAssignmentMod.createHandler({ repo });

  const host = { sub: 'sub-host', email: 'host@example.com', name: 'Alex Winter' };
  const p2 = { sub: 'sub-p2', email: 'p2@example.com', name: 'Elena Green' };
  const p3 = { sub: 'sub-p3', email: 'p3@example.com', name: 'Noah Holly' };

  const cRes = await createEvent(
    cognitoEvent(host, {
      body: {
        name: 'SAM Integration Swap',
        eventDate: '2026-12-24',
        minBudget: 20,
        maxBudget: 35,
        maxParticipants: 3
      }
    })
  );
  assert.equal(cRes.statusCode, 201);
  const created = JSON.parse(cRes.body).event;

  assert.equal(
    (await joinEvent(cognitoEvent(p2, { body: { inviteCode: created.inviteCode } }))).statusCode,
    200
  );
  assert.equal(
    (await joinEvent(cognitoEvent(p3, { body: { inviteCode: created.inviteCode } }))).statusCode,
    200
  );

  // Capacity check enforced via Member 4 transactional addParticipant.
  const p4 = { sub: 'sub-p4', email: 'p4@example.com', name: 'Maya Frost' };
  const fullRes = await joinEvent(
    cognitoEvent(p4, { body: { inviteCode: created.inviteCode } })
  );
  assert.equal(fullRes.statusCode, 409);

  const listRes = await getEvents(cognitoEvent(host));
  assert.equal(listRes.statusCode, 200);
  assert.equal(JSON.parse(listRes.body).events.length, 1);

  assert.equal(
    (await generateAssignments(cognitoEvent(host, { body: { eventId: created.eventId } }))).statusCode,
    200
  );

  docClient.clearCommandLog();
  const assignRes = await getMyAssignment(
    cognitoEvent(host, { queryStringParameters: { eventId: created.eventId } })
  );
  assert.equal(assignRes.statusCode, 200);

  // Verify GetMyAssignment only uses Get on SecretSantaAssignments.
  const assignCmds = docClient
    .getCommandLog()
    .filter((entry) => entry.TableName === 'SecretSantaAssignments');
  assert.equal(assignCmds.length, 1);
  assert.equal(assignCmds[0].type, 'Get');
});

test('live repository mode enforces configured env vars and builds AWS SDK DocumentClient', () => {
  const prevEnv = { ...process.env };
  try {
    delete process.env.AWS_REGION;
    delete process.env.EVENTS_TABLE_NAME;
    assert.throws(
      () => createDynamoRepository(),
      (err) => err.code === 'MISSING_ENV_CONFIG' && err.statusCode === 500
    );

    process.env.AWS_REGION = 'eu-north-1';
    process.env.EVENTS_TABLE_NAME = 'SecretSantaEvents';
    process.env.EVENTS_INVITE_INDEX = 'InviteCodeIndex';
    process.env.PARTICIPANTS_TABLE_NAME = 'SecretSantaParticipants';
    process.env.PARTICIPANTS_BY_USER_INDEX = 'UserEventsIndex';
    process.env.WISHLISTS_TABLE_NAME = 'SecretSantaWishlists';
    process.env.RESTRICTIONS_TABLE_NAME = 'SecretSantaRestrictions';
    process.env.ASSIGNMENTS_TABLE_NAME = 'SecretSantaAssignments';

    const liveRepo = createDynamoRepository();
    assert.equal(typeof liveRepo.createEvent, 'function');
    assert.equal(typeof liveRepo.getAssignmentForGiver, 'function');
  } finally {
    process.env = prevEnv;
  }
});

test('SAM deployment package copy (backend/src/db/member4) matches database/src', () => {
  const srcRoot = path.resolve(__dirname, '../../database/src');
  const pkgRoot = path.resolve(__dirname, '../src/db/member4');

  function listFiles(dir, base = dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...listFiles(full, base));
      else out.push(path.relative(base, full));
    }
    return out.sort();
  }

  const srcFiles = listFiles(srcRoot);
  const pkgFiles = listFiles(pkgRoot);
  assert.deepEqual(pkgFiles, srcFiles);

  for (const rel of srcFiles) {
    const a = fs.readFileSync(path.join(srcRoot, rel), 'utf8');
    const b = fs.readFileSync(path.join(pkgRoot, rel), 'utf8');
    assert.equal(b, a, `Packaged file ${rel} differs from database/src/${rel}`);
  }

  // Also verify packaged module loads directly inside backend/.
  const packagedMod = require('../src/db/member4/repositories/secretSantaRepository');
  assert.equal(typeof packagedMod.createDatabaseRepository, 'function');
});

test('template.yaml defines least-privilege IAM policies and required env vars', () => {
  const templateText = fs.readFileSync(path.resolve(__dirname, '../template.yaml'), 'utf8');

  const getSection = (name) => {
    const start = templateText.indexOf(`  ${name}:`);
    assert.notEqual(start, -1, `Missing SAM resource ${name}`);
    const rest = templateText.slice(start + 1);
    const nextMatch = rest.search(/\n  [A-Z][A-Za-z0-9]+:/);
    return nextMatch === -1
      ? templateText.slice(start)
      : templateText.slice(start, start + 1 + nextMatch);
  };

  const joinSec = getSection('JoinEventFunction');
  assert.match(joinSec, /dynamodb:GetItem/);
  assert.match(joinSec, /dynamodb:UpdateItem/);
  assert.match(joinSec, /dynamodb:Query/);
  assert.match(joinSec, /EventsInviteIndexName/);

  for (const fnName of ['GetMyAssignmentFunction', 'GetWishlistFunction']) {
    const sec = getSection(fnName);
    assert.match(sec, /dynamodb:GetItem/);
    assert.match(sec, /table\/\$\{AssignmentsTableName\}/);
    assert.doesNotMatch(
      sec,
      /DynamoDBReadPolicy:\s*\n\s*TableName:\s*!Ref AssignmentsTableName/,
      `${fnName} must not use broad DynamoDBReadPolicy on AssignmentsTableName`
    );
  }

  const saveWishSec = getSection('SaveWishlistFunction');

  // SaveWishlist requires only these operations on the Wishlists table.
  assert.match(saveWishSec, /dynamodb:Query/);
  assert.match(saveWishSec, /dynamodb:PutItem/);
  assert.match(saveWishSec, /dynamodb:DeleteItem/);
  assert.match(saveWishSec, /dynamodb:BatchWriteItem/);
  assert.match(saveWishSec, /table\/\$\{WishlistsTableName\}/);

  assert.doesNotMatch(
    saveWishSec,
    /DynamoDBCrudPolicy/,
    'SaveWishlist must not use broad DynamoDBCrudPolicy'
  );

  const getWishSec = getSection('GetWishlistFunction');

  // GetWishlist requires Query permission on the Wishlists table.
  assert.match(getWishSec, /dynamodb:Query/);
  assert.match(getWishSec, /table\/\$\{WishlistsTableName\}/);

  assert.doesNotMatch(
    getWishSec,
    /DynamoDBReadPolicy/,
    'GetWishlist must not use broad DynamoDBReadPolicy'
  );

  for (const fnName of [
    'GetEventDetailsFunction',
    'UpdateEventFunction',
    'GetRestrictionsFunction',
    'UpdateWishlistItemFunction',
    'DeleteWishlistItemFunction',
    'GetProfileFunction',
    'UpdateProfileFunction'
  ]) {
    const sec = getSection(fnName);
    assert.doesNotMatch(sec, /DynamoDB(Crud|Read)Policy/);
  }
  assert.match(getSection('GetRestrictionsFunction'), /dynamodb:GetItem/);
  assert.match(getSection('GetRestrictionsFunction'), /dynamodb:Query/);
  assert.match(getSection('GetRestrictionsFunction'), /table\/\$\{RestrictionsTableName\}/);
  assert.match(getSection('GetMyAssignmentFunction'), /table\/\$\{ProfilesTableName\}/);
  assert.match(getSection('UpdateEventFunction'), /dynamodb:GetItem/);
  assert.match(getSection('UpdateEventFunction'), /dynamodb:UpdateItem/);
  assert.match(getSection('UpdateEventFunction'), /dynamodb:Query/);
  assert.match(getSection('GetProfileFunction'), /dynamodb:GetItem/);
  assert.match(getSection('UpdateProfileFunction'), /dynamodb:UpdateItem/);
  assert.match(templateText, /PROFILES_TABLE_NAME:\s*!Ref ProfilesTableName/);
});
