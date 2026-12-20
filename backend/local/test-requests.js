'use strict';

/**
 * Local End-to-End Request Runner against the Express Testing Adapter.
 * Executes live HTTP requests for all backend workflows and prints formatted JSON responses.
 *
 * Usage:
 *   Terminal 1: npm run local:server
 *   Terminal 2: npm run local:test
 *   (Or run standalone with --self-host to auto-boot an ephemeral server in the same process.)
 */

let baseUrl = process.env.LOCAL_API_URL || 'http://127.0.0.1:4500';

async function callEndpoint(label, method, path, { user = 'test-organizer-1', body } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'x-dev-user-sub': user
  };

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }

  console.log(`\n=== ${label} (${method} ${path}) -> HTTP ${res.status} ===`);
  console.log(JSON.stringify(parsed, null, 2));
  return { status: res.status, data: parsed };
}

async function runAllDemoRequests() {
  // 0. Health check
  await callEndpoint('0. Health & Seeded Data', 'GET', '/health');

  // 1. Create event (as test-organizer-1)
  const createRes = await callEndpoint('1. Create Event', 'POST', '/events', {
    user: 'test-organizer-1',
    body: {
      name: 'Secret Santa Local Demo',
      description: 'Testing all Lambda endpoints locally before AWS deployment.',
      eventDate: '2026-12-25',
      exchangeDate: '2026-12-25',
      minBudget: 20,
      maxBudget: 40,
      maxParticipants: 10,
      location: 'Virtual & Main Lounge'
    }
  });

  const createdEvent = createRes.data.event;
  if (!createdEvent || !createdEvent.eventId) {
    throw new Error('CreateEvent failed; aborting remaining demo requests.');
  }

  // 2. Join event (4 participants join using inviteCode)
  const joinUsers = ['test-member-2', 'test-member-3', 'test-member-4', 'test-member-5'];
  for (const uid of joinUsers) {
    await callEndpoint(`2. Join Event (${uid})`, 'POST', '/events/join', {
      user: uid,
      body: { inviteCode: createdEvent.inviteCode }
    });
  }

  // 3. Get events & participants
  await callEndpoint('3a. Get Events (test-organizer-1)', 'GET', '/events', { user: 'test-organizer-1' });
  await callEndpoint(
    '3b. Get Participants',
    'GET',
    `/events/${createdEvent.eventId}/participants`,
    { user: 'test-member-2' }
  );

  // 4. Save wishlists
  for (const uid of ['test-organizer-1', 'test-member-2', 'test-member-3', 'test-member-4', 'test-member-5']) {
    await callEndpoint(`4. Save Wishlist (${uid})`, 'POST', '/wishlist', {
      user: uid,
      body: {
        eventId: createdEvent.eventId,
        items: [
          {
            name: `Holiday Gift for ${uid}`,
            description: 'Cozy winter favorite within budget.',
            category: 'Cozy & Apparel',
            estimatedPrice: 28,
            productLink: 'https://example.com/gift'
          }
        ],
        preferences: {
          favoriteColors: 'Forest Green & Gold',
          hobbies: 'Reading & Coffee',
          avoidances: 'None'
        }
      }
    });
  }

  // 5. Save restrictions (organizer excludes mutual match with test-member-2)
  await callEndpoint('5. Save Restrictions', 'POST', '/restrictions', {
    user: 'test-organizer-1',
    body: {
      eventId: createdEvent.eventId,
      restrictions: [
        {
          giverId: 'test-organizer-1',
          excludedRecipientId: 'test-member-2',
          mutual: true
        }
      ]
    }
  });

  // 6. Generate assignments
  await callEndpoint('6. Generate Assignments', 'POST', '/assignments/generate', {
    user: 'test-organizer-1',
    body: { eventId: createdEvent.eventId }
  });

  // 7. Get my assignment
  await callEndpoint(
    '7a. Get My Assignment (test-organizer-1)',
    'GET',
    `/assignments/me?eventId=${encodeURIComponent(createdEvent.eventId)}`,
    { user: 'test-organizer-1' }
  );
  await callEndpoint(
    '7b. Get My Assignment (test-member-2)',
    'GET',
    `/assignments/me?eventId=${encodeURIComponent(createdEvent.eventId)}`,
    { user: 'test-member-2' }
  );

  // 8. Handle participant dropout (drop test-member-5 and regenerate)
  await callEndpoint('8. Handle Participant Dropout (test-member-5)', 'POST', '/participants/dropout', {
    user: 'test-organizer-1',
    body: {
      eventId: createdEvent.eventId,
      participantId: 'test-member-5',
      reason: 'Out of town for the holidays',
      regenerate: true
    }
  });

  // 9. Verify updated assignment after dropout
  await callEndpoint(
    '9. Get My Assignment After Dropout (test-organizer-1)',
    'GET',
    `/assignments/me?eventId=${encodeURIComponent(createdEvent.eventId)}`,
    { user: 'test-organizer-1' }
  );

  // 10. Verify error handling (unauthorized & dropped participant)
  await callEndpoint(
    '10. Dropped Participant Blocked From Assignment',
    'GET',
    `/assignments/me?eventId=${encodeURIComponent(createdEvent.eventId)}`,
    { user: 'test-member-5' }
  );
}

async function main() {
  let serverInstance = null;
  if (process.argv.includes('--self-host')) {
    const { createLocalApp } = require('./server');
    const app = createLocalApp();
    serverInstance = await new Promise((resolve) => {
      const srv = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${srv.address().port}`;
        resolve(srv);
      });
    });
  }

  try {
    await runAllDemoRequests();
  } finally {
    if (serverInstance) {
      serverInstance.close();
    }
  }
}

main().catch((err) => {
  console.error('Demo request runner failed:', err.message);
  process.exit(1);
});
