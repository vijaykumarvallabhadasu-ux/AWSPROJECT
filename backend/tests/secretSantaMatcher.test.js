'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateSecretSantaAssignments } = require('../src/algorithm/secretSantaMatcher');

function assertValidBijection(participants, assignments, restrictions = []) {
  assert.equal(assignments.length, participants.length);

  const participantSet = new Set(participants);
  const givers = new Set();
  const recipients = new Set();
  const blocked = new Set(
    restrictions.map((r) => `${r.giverId}->${r.excludedRecipientId}`)
  );

  for (const pair of assignments) {
    assert.ok(participantSet.has(pair.giverId), `Unknown giver ${pair.giverId}`);
    assert.ok(participantSet.has(pair.recipientId), `Unknown recipient ${pair.recipientId}`);
    assert.notEqual(pair.giverId, pair.recipientId, 'Self-assignment is forbidden');
    assert.ok(
      !blocked.has(`${pair.giverId}->${pair.recipientId}`),
      `Violated restriction ${pair.giverId}->${pair.recipientId}`
    );
    givers.add(pair.giverId);
    recipients.add(pair.recipientId);
  }

  assert.equal(givers.size, participants.length, 'Every participant must give once');
  assert.equal(recipients.size, participants.length, 'Every participant must receive once');
}

test('generates valid assignment for 2 participants', () => {
  const result = generateSecretSantaAssignments(['u1', 'u2']);
  assert.equal(result.ok, true);
  assertValidBijection(['u1', 'u2'], result.assignments);
});

test('generates valid assignment for 12 participants with mutual restrictions', () => {
  const participants = Array.from({ length: 12 }, (_, i) => `user-${i + 1}`);
  const restrictions = [
    { giverId: 'user-1', excludedRecipientId: 'user-2' },
    { giverId: 'user-2', excludedRecipientId: 'user-1' },
    { giverId: 'user-3', excludedRecipientId: 'user-4' },
    { giverId: 'user-4', excludedRecipientId: 'user-3' }
  ];

  const result = generateSecretSantaAssignments(participants, restrictions);
  assert.equal(result.ok, true);
  assertValidBijection(participants, result.assignments, restrictions);
});

test('solves tightly constrained graph where greedy order would fail', () => {
  // u1 cannot gift u2 or u3 -> must gift u4.
  // u2 cannot gift u3 or u4 -> must gift u1.
  const participants = ['u1', 'u2', 'u3', 'u4'];
  const restrictions = [
    { giverId: 'u1', excludedRecipientId: 'u2' },
    { giverId: 'u1', excludedRecipientId: 'u3' },
    { giverId: 'u2', excludedRecipientId: 'u3' },
    { giverId: 'u2', excludedRecipientId: 'u4' },
    { giverId: 'u3', excludedRecipientId: 'u1' }
  ];

  const result = generateSecretSantaAssignments(participants, restrictions);
  assert.equal(result.ok, true);
  assertValidBijection(participants, result.assignments, restrictions);
});

test('fails cleanly when fewer than 2 participants', () => {
  assert.equal(generateSecretSantaAssignments([]).ok, false);
  assert.equal(generateSecretSantaAssignments(['only-one']).ok, false);
});

test('detects impossible constraints when a giver has no eligible recipients', () => {
  const participants = ['u1', 'u2', 'u3'];
  const restrictions = [
    { giverId: 'u1', excludedRecipientId: 'u2' },
    { giverId: 'u1', excludedRecipientId: 'u3' }
  ];

  const result = generateSecretSantaAssignments(participants, restrictions);
  assert.equal(result.ok, false);
  assert.match(result.reason, /no eligible recipients/i);
});

test('detects impossible constraints when two givers are forced into the same recipient', () => {
  // u1 -> u2 only, u3 -> u2 only: impossible bijection
  const participants = ['u1', 'u2', 'u3'];
  const restrictions = [
    { giverId: 'u1', excludedRecipientId: 'u3' },
    { giverId: 'u3', excludedRecipientId: 'u1' }
  ];

  const result = generateSecretSantaAssignments(participants, restrictions);
  assert.equal(result.ok, false);
  assert.match(result.reason, /no valid/i);
});
