'use strict';

/**
 * Local In-Memory Mock Database Repository (for local Express testing only).
 * Implements the exact same async repository interface as src/db/repositories.js
 * and starts completely empty with no seeded demo events or users.
 */

function createLocalMockRepo() {
  const events = new Map();
  const participants = new Map();
  const wishlists = new Map();
  const restrictions = new Map();
  const assignments = new Map();
  const profiles = new Map();

  return {
    async createEvent(record) {
      const saved = {
        ...record,
        participantCount:
          record.participantCount !== undefined ? Number(record.participantCount) : 0
      };
      events.set(record.eventId, saved);
      return { ...saved };
    },
    async getEventById(eventId) {
      const evt = events.get(eventId);
      return evt ? { ...evt } : null;
    },
    async getEventByInviteCode(inviteCode) {
      const normalized = String(inviteCode || '').trim().toUpperCase();
      for (const evt of events.values()) {
        if (evt.inviteCode === normalized) return { ...evt };
      }
      return null;
    },
    async updateEventStatus(eventId, status, extra = {}, options = {}) {
      const evt = events.get(eventId);
      if (!evt) return null;
      if (options && options.expectedStatus && evt.status !== options.expectedStatus) {
        const conflictErr = new Error('Secret Santa draw has already been completed for this event.');
        conflictErr.name = 'DrawAlreadyCompletedError';
        conflictErr.statusCode = 409;
        throw conflictErr;
      }
      const updated = { ...evt, status, ...extra, updatedAt: new Date().toISOString() };
      events.set(eventId, updated);
      return updated;
    },
    async updateEvent(eventId, updates = {}) {
      const evt = events.get(eventId);
      if (!evt) return null;
      const ALLOWED_FIELDS = [
        'name',
        'description',
        'eventDate',
        'exchangeDate',
        'minBudget',
        'maxBudget',
        'maxParticipants',
        'location'
      ];
      const next = { ...evt };
      for (const field of ALLOWED_FIELDS) {
        if (updates[field] !== undefined) {
          next[field] = updates[field];
        }
      }
      next.updatedAt = new Date().toISOString();
      events.set(eventId, next);
      return { ...next };
    },
    async addParticipant(record) {
      if (!participants.has(record.eventId)) {
        participants.set(record.eventId, new Map());
      }
      const evtParticipants = participants.get(record.eventId);
      const existing = evtParticipants.get(record.userId);
      if (existing && existing.status !== 'DROPPED') {
        const dupErr = new Error('Participant is already an active member of this event.');
        dupErr.name = 'AlreadyJoinedError';
        dupErr.statusCode = 409;
        throw dupErr;
      }

      const evt = events.get(record.eventId);
      const activeCount = [...evtParticipants.values()].filter((p) => p.status !== 'DROPPED').length;
      if (!evt || evt.status !== 'OPEN' || (evt.maxParticipants && activeCount >= evt.maxParticipants)) {
        const capErr = new Error(
          'Event is missing, closed for joining, or has reached maximum participant capacity.'
        );
        capErr.name = 'EventCapacityOrStatusError';
        capErr.statusCode = 409;
        throw capErr;
      }

      const saved = { ...record, status: record.status || 'ACTIVE' };
      evtParticipants.set(record.userId, saved);
      events.set(record.eventId, { ...evt, participantCount: activeCount + 1 });
      return { ...saved };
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
      const evt = events.get(eventId);
      if (evt) {
        const activeCount = [...participants.get(eventId).values()].filter(
          (p) => p.status !== 'DROPPED'
        ).length;
        events.set(eventId, { ...evt, participantCount: activeCount });
      }
      return updated;
    },
    async saveWishlist(eventId, userId, items, preferences) {
      const existing = wishlists.get(`${eventId}#${userId}`);
      const effectivePreferences =
        preferences !== undefined ? preferences : (existing && existing.preferences) || {};
      const saved = {
        eventId,
        userId,
        items: items.map((item, idx) => ({
          ...item,
          giftId: item.giftId || `gift-${Date.now()}-${idx}`,
          productLink: item.productLink || '',
          updatedAt: new Date().toISOString()
        })),
        preferences: effectivePreferences
      };
      wishlists.set(`${eventId}#${userId}`, saved);
      return {
        ...saved,
        items: saved.items.map((row) => ({ ...row }))
      };
    },
    async getWishlist(eventId, userId) {
      const stored = wishlists.get(`${eventId}#${userId}`);
      if (!stored) {
        return { eventId, userId, items: [], preferences: {} };
      }
      return {
        eventId,
        userId,
        items: stored.items.map((row) => ({ ...row })),
        preferences: { ...(stored.preferences || {}) }
      };
    },
    async updateWishlistItem(eventId, userId, giftId, updates) {
      const stored = wishlists.get(`${eventId}#${userId}`);
      const idx = stored ? stored.items.findIndex((row) => row.giftId === giftId) : -1;
      if (idx === -1) {
        const notFound = new Error('Wishlist item not found for this event.');
        notFound.name = 'WishlistItemNotFoundError';
        notFound.statusCode = 404;
        throw notFound;
      }
      const updated = {
        ...stored.items[idx],
        ...updates,
        giftId,
        productLink: updates.productLink || '',
        updatedAt: new Date().toISOString()
      };
      stored.items[idx] = updated;
      return { ...updated };
    },
    async deleteWishlistItem(eventId, userId, giftId) {
      const stored = wishlists.get(`${eventId}#${userId}`);
      const idx = stored ? stored.items.findIndex((row) => row.giftId === giftId) : -1;
      if (idx === -1) {
        const notFound = new Error('Wishlist item not found for this event.');
        notFound.name = 'WishlistItemNotFoundError';
        notFound.statusCode = 404;
        throw notFound;
      }
      stored.items.splice(idx, 1);
      return { deleted: true, eventId, userId, giftId };
    },
    async getUserProfile(userId) {
      const p = profiles.get(userId);
      if (!p) return null;
      return {
        ...p,
        preferences: {
          favoriteColors: String((p.preferences && p.preferences.favoriteColors) || ''),
          hobbies: String((p.preferences && p.preferences.hobbies) || ''),
          giftStyle: String((p.preferences && p.preferences.giftStyle) || ''),
          avoidances: String((p.preferences && p.preferences.avoidances) || '')
        }
      };
    },
    async upsertUserProfile(userId, updates) {
      const existing = profiles.get(userId);
      const now = new Date().toISOString();
      const rawPrefs =
        updates.preferences && typeof updates.preferences === 'object' ? updates.preferences : {};
      const saved = {
        userId,
        fullName: updates.fullName,
        phone: updates.phone || '',
        emailNotifications: Boolean(updates.emailNotifications),
        privacyMode: Boolean(updates.privacyMode),
        preferences: {
          favoriteColors: String(rawPrefs.favoriteColors || ''),
          hobbies: String(rawPrefs.hobbies || ''),
          giftStyle: String(rawPrefs.giftStyle || ''),
          avoidances: String(rawPrefs.avoidances || '')
        },
        createdAt: (existing && existing.createdAt) || now,
        updatedAt: now
      };
      profiles.set(userId, saved);
      return {
        ...saved,
        preferences: { ...saved.preferences }
      };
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
  createLocalMockRepo
};
