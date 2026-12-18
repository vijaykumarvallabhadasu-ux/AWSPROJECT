'use strict';

/**
 * Local In-Memory Mock Database Repository (for local Express testing only).
 * Implements the exact same async repository interface as src/db/repositories.js
 * and pre-seeds sample Secret Santa events, participants, and wishlists.
 */

const SAMPLE_USERS = {
  'user-alex': { sub: 'user-alex', name: 'Alex Winter', email: 'alex.winter@example.com' },
  'user-elena': { sub: 'user-elena', name: 'Elena Green', email: 'elena.green@example.com' },
  'user-noah': { sub: 'user-noah', name: 'Noah Holly', email: 'noah.holly@example.com' },
  'user-maya': { sub: 'user-maya', name: 'Maya Frost', email: 'maya.frost@example.com' },
  'user-liam': { sub: 'user-liam', name: 'Liam Pine', email: 'liam.pine@example.com' }
};

function createLocalMockRepo() {
  const events = new Map();
  const participants = new Map();
  const wishlists = new Map();
  const restrictions = new Map();
  const assignments = new Map();

  // Seed sample events & participants
  const now = '2026-12-18T10:00:00.000Z';
  const seedEvents = [
    {
      eventId: 'evt-sample-office',
      name: 'Winter Office Exchange',
      description: 'Annual office Secret Santa swap with cocoa and festive treats.',
      eventDate: '2026-12-22',
      exchangeDate: '2026-12-22',
      minBudget: 20,
      maxBudget: 35,
      maxParticipants: 16,
      location: 'Main Office Lounge & Zoom',
      organizerId: 'user-alex',
      organizerName: 'Alex Winter',
      inviteCode: 'OFFICE26',
      status: 'OPEN',
      createdAt: now,
      updatedAt: now
    },
    {
      eventId: 'evt-sample-family',
      name: 'North Pole Family Swap',
      description: 'Christmas Eve family gift exchange around the fireplace.',
      eventDate: '2026-12-24',
      exchangeDate: '2026-12-24',
      minBudget: 30,
      maxBudget: 50,
      maxParticipants: 10,
      location: 'Winter Family Home',
      organizerId: 'user-elena',
      organizerName: 'Elena Green',
      inviteCode: 'FAMILY26',
      status: 'OPEN',
      createdAt: now,
      updatedAt: now
    }
  ];

  seedEvents.forEach((evt) => {
    events.set(evt.eventId, evt);
    participants.set(evt.eventId, new Map());
  });

  // Seed participants for Winter Office Exchange
  ['user-alex', 'user-elena', 'user-noah', 'user-maya'].forEach((uid, idx) => {
    const user = SAMPLE_USERS[uid];
    participants.get('evt-sample-office').set(uid, {
      eventId: 'evt-sample-office',
      userId: uid,
      name: user.name,
      email: user.email,
      role: idx === 0 ? 'HOST' : 'PARTICIPANT',
      status: 'ACTIVE',
      joinedAt: now
    });
  });

  // Seed participants for North Pole Family Swap
  ['user-elena', 'user-alex', 'user-liam'].forEach((uid, idx) => {
    const user = SAMPLE_USERS[uid];
    participants.get('evt-sample-family').set(uid, {
      eventId: 'evt-sample-family',
      userId: uid,
      name: user.name,
      email: user.email,
      role: idx === 0 ? 'HOST' : 'PARTICIPANT',
      status: 'ACTIVE',
      joinedAt: now
    });
  });

  // Seed sample wishlists for Winter Office Exchange
  wishlists.set('evt-sample-office#user-elena', {
    eventId: 'evt-sample-office',
    userId: 'user-elena',
    items: [
      {
        giftId: 'gift-seed-1',
        name: 'Ceramic Pour-Over Dripper',
        description: 'Forest green or cream ceramic finish.',
        category: 'Home & Kitchen',
        estimatedPrice: 28,
        productLink: 'https://example.com/dripper'
      }
    ],
    preferences: {
      favoriteColors: 'Forest Green, Cream',
      hobbies: 'Morning coffee, baking',
      giftStyle: 'Cozy & practical',
      avoidances: 'No hazelnuts'
    }
  });

  wishlists.set('evt-sample-office#user-noah', {
    eventId: 'evt-sample-office',
    userId: 'user-noah',
    items: [
      {
        giftId: 'gift-seed-2',
        name: 'Merino Wool Winter Socks',
        description: 'Size M/L warm crew socks.',
        category: 'Cozy & Apparel',
        estimatedPrice: 22,
        productLink: ''
      }
    ],
    preferences: {
      favoriteColors: 'Burgundy, Charcoal',
      hobbies: 'Hiking, board games',
      giftStyle: 'Outdoorsy',
      avoidances: 'None'
    }
  });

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
      const updated = { ...evt, status, ...extra, updatedAt: new Date().toISOString() };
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
      const memberships = [];
      for (const evtMap of participants.values()) {
        if (evtMap.has(userId)) memberships.push({ ...evtMap.get(userId) });
      }
      return memberships;
    },
    async markParticipantDropped(eventId, userId, reason = '') {
      const existing = participants.get(eventId)?.get(userId);
      if (!existing) return null;
      const updated = {
        ...existing,
        status: 'DROPPED',
        droppedAt: new Date().toISOString(),
        dropReason: reason
      };
      participants.get(eventId).set(userId, updated);
      return updated;
    },
    async saveWishlist(eventId, userId, items, preferences) {
      const saved = {
        eventId,
        userId,
        items: items.map((item, idx) => ({
          giftId: item.giftId || `gift-${Date.now()}-${idx}`,
          ...item,
          updatedAt: new Date().toISOString()
        })),
        preferences: preferences || {}
      };
      wishlists.set(`${eventId}#${userId}`, saved);
      return saved;
    },
    async getWishlist(eventId, userId) {
      return (
        wishlists.get(`${eventId}#${userId}`) || {
          eventId,
          userId,
          items: [],
          preferences: {}
        }
      );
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

module.exports = {
  SAMPLE_USERS,
  createLocalMockRepo
};
