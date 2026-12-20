'use strict';

const { createHttpError } = require('./http');

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function requireNonEmptyString(value, fieldName, { min = 1, max = 300 } = {}) {
  if (typeof value !== 'string') {
    throw createHttpError(400, `${fieldName} is required and must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min) {
    throw createHttpError(400, `${fieldName} must be at least ${min} character(s).`);
  }
  if (trimmed.length > max) {
    throw createHttpError(400, `${fieldName} must not exceed ${max} characters.`);
  }
  return trimmed;
}

function optionalString(value, fieldName, { max = 500 } = {}) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') {
    throw createHttpError(400, `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw createHttpError(400, `${fieldName} must not exceed ${max} characters.`);
  }
  return trimmed;
}

function requireIsoDate(value, fieldName) {
  const str = requireNonEmptyString(value, fieldName, { min: 10, max: 10 });
  if (!ISO_DATE_RE.test(str) || Number.isNaN(new Date(`${str}T00:00:00Z`).getTime())) {
    throw createHttpError(400, `${fieldName} must be a valid YYYY-MM-DD date.`);
  }
  return str;
}

function requirePositiveNumber(value, fieldName, { min = 0.01, max = 100000 } = {}) {
  const num = Number(value);
  if (value === undefined || value === null || value === '' || !Number.isFinite(num)) {
    throw createHttpError(400, `${fieldName} must be a valid number.`);
  }
  if (num < min || num > max) {
    throw createHttpError(400, `${fieldName} must be between ${min} and ${max}.`);
  }
  return num;
}

function validateSafeHttpUrl(value, fieldName) {
  const str = optionalString(value, fieldName, { max: 1000 });
  if (!str) return '';
  try {
    const parsed = new URL(str);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Invalid protocol');
    }
    return str;
  } catch {
    throw createHttpError(400, `${fieldName} must be a valid http:// or https:// URL.`);
  }
}

function validateCreateEventPayload(body) {
  const name = requireNonEmptyString(body.name || body.title, 'Event name', { min: 3, max: 120 });
  const description = optionalString(body.description || body.notes, 'Event description', {
    max: 1000
  });
  const eventDate = requireIsoDate(body.eventDate || body.date, 'Event date');
  const exchangeDate = body.exchangeDate
    ? requireIsoDate(body.exchangeDate, 'Gift exchange date')
    : eventDate;

  const minBudget =
    body.minBudget !== undefined
      ? requirePositiveNumber(body.minBudget, 'Minimum gift budget', { min: 1, max: 10000 })
      : requirePositiveNumber(body.budget, 'Gift budget', { min: 1, max: 10000 });
  const maxBudget =
    body.maxBudget !== undefined
      ? requirePositiveNumber(body.maxBudget, 'Maximum gift budget', { min: 1, max: 10000 })
      : minBudget;

  if (maxBudget < minBudget) {
    throw createHttpError(
      400,
      'Maximum gift budget must be greater than or equal to minimum gift budget.'
    );
  }

  const maxParticipants =
    body.maxParticipants !== undefined
      ? Math.trunc(
        requirePositiveNumber(body.maxParticipants, 'Maximum participants', {
          min: 2,
          max: 500
        })
      )
      : 50;

  if (body.maxParticipants !== undefined && !Number.isInteger(Number(body.maxParticipants))) {
    throw createHttpError(400, 'Maximum participants must be a whole number.');
  }

  const location = optionalString(body.location, 'Event location', { max: 200 });
  const group = optionalString(body.group, 'Event group', { max: 80 });

  return {
    name,
    description,
    eventDate,
    exchangeDate,
    minBudget,
    maxBudget,
    maxParticipants,
    location,
    group
  };
}

function validateUpdateEventPayload(body, existingEvent, activeParticipantCount = 1) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Event update payload must be an object.');
  }

  const isLockedAfterDraw = String((existingEvent && existingEvent.status) || 'OPEN').toUpperCase() !== 'OPEN';

  if (isLockedAfterDraw) {
    const forbiddenChanges = [];
    if (body.name !== undefined && String(body.name).trim() !== String(existingEvent.name || '').trim()) {
      forbiddenChanges.push('name');
    }
    if (body.title !== undefined && String(body.title).trim() !== String(existingEvent.name || '').trim()) {
      forbiddenChanges.push('name');
    }
    if (body.eventDate !== undefined && String(body.eventDate).trim() !== String(existingEvent.eventDate || '').trim()) {
      forbiddenChanges.push('eventDate');
    }
    if (
      body.exchangeDate !== undefined &&
      String(body.exchangeDate).trim() !== String(existingEvent.exchangeDate || existingEvent.eventDate || '').trim()
    ) {
      forbiddenChanges.push('exchangeDate');
    }
    if (body.minBudget !== undefined && Number(body.minBudget) !== Number(existingEvent.minBudget)) {
      forbiddenChanges.push('minBudget');
    }
    if (body.maxBudget !== undefined && Number(body.maxBudget) !== Number(existingEvent.maxBudget)) {
      forbiddenChanges.push('maxBudget');
    }
    if (
      body.maxParticipants !== undefined &&
      Number(body.maxParticipants) !== Number(existingEvent.maxParticipants)
    ) {
      forbiddenChanges.push('maxParticipants');
    }

    if (forbiddenChanges.length > 0) {
      throw createHttpError(
        409,
        'The Secret Santa draw has already completed. Only event description and location can be edited now.',
        'EVENT_DRAW_LOCKED'
      );
    }

    const description =
      body.description !== undefined
        ? requireNonEmptyString(body.description, 'Event description', { min: 3, max: 1000 })
        : String(existingEvent.description || '');
    const location =
      body.location !== undefined
        ? requireNonEmptyString(body.location, 'Event location', { min: 2, max: 200 })
        : String(existingEvent.location || '');

    return { description, location };
  }

  const name = requireNonEmptyString(
    body.name !== undefined ? body.name : body.title !== undefined ? body.title : existingEvent.name,
    'Event name',
    { min: 3, max: 120 }
  );
  const description = requireNonEmptyString(
    body.description !== undefined ? body.description : body.notes !== undefined ? body.notes : existingEvent.description,
    'Event description',
    { min: 3, max: 1000 }
  );
  const eventDate = requireIsoDate(
    body.eventDate !== undefined ? body.eventDate : body.date !== undefined ? body.date : existingEvent.eventDate,
    'Event date'
  );
  const exchangeDate = requireIsoDate(
    body.exchangeDate !== undefined ? body.exchangeDate : existingEvent.exchangeDate || eventDate,
    'Gift exchange date'
  );

  if (exchangeDate < eventDate) {
    throw createHttpError(400, 'Gift exchange date must not be earlier than the event date.');
  }

  const minBudget = requirePositiveNumber(
    body.minBudget !== undefined ? body.minBudget : existingEvent.minBudget,
    'Minimum gift budget',
    { min: 1, max: 10000 }
  );
  const maxBudget = requirePositiveNumber(
    body.maxBudget !== undefined ? body.maxBudget : existingEvent.maxBudget,
    'Maximum gift budget',
    { min: 1, max: 10000 }
  );

  if (minBudget > maxBudget) {
    throw createHttpError(400, 'Minimum gift budget cannot exceed maximum gift budget.');
  }

  const rawMaxPart =
    body.maxParticipants !== undefined ? body.maxParticipants : existingEvent.maxParticipants;
  if (!Number.isInteger(Number(rawMaxPart))) {
    throw createHttpError(400, 'Maximum participants must be a whole number.');
  }
  const maxParticipants = Math.trunc(
    requirePositiveNumber(rawMaxPart, 'Maximum participants', { min: 1, max: 500 })
  );

  if (maxParticipants < activeParticipantCount) {
    throw createHttpError(
      400,
      `Maximum participants cannot be less than the number of participants who have already joined (${activeParticipantCount}).`
    );
  }

  const location = requireNonEmptyString(
    body.location !== undefined ? body.location : existingEvent.location,
    'Event location',
    { min: 2, max: 200 }
  );

  return {
    name,
    description,
    eventDate,
    exchangeDate,
    minBudget,
    maxBudget,
    maxParticipants,
    location
  };
}

function validateJoinEventPayload(body) {
  const inviteCode = requireNonEmptyString(body.inviteCode, 'Invite code', {
    min: 4,
    max: 24
  }).toUpperCase();
  return { inviteCode };
}

function validateSaveWishlistPayload(body) {
  const eventId = requireNonEmptyString(body.eventId, 'eventId', { min: 2, max: 100 });
  const itemsInput = Array.isArray(body.items)
    ? body.items
    : [
      {
        giftId: body.giftId,
        name: body.name,
        description: body.description,
        category: body.category,
        estimatedPrice: body.estimatedPrice,
        productLink: body.productLink
      }
    ];

  if (itemsInput.length === 0 || itemsInput.length > 25) {
    throw createHttpError(400, 'Wishlist must contain between 1 and 25 items.');
  }

  const items = itemsInput.map((item, idx) => ({
    giftId: optionalString(item.giftId, `items[${idx}].giftId`, { max: 100 }) || undefined,
    name: requireNonEmptyString(item.name, `items[${idx}].name`, { min: 2, max: 120 }),
    description: requireNonEmptyString(item.description, `items[${idx}].description`, {
      min: 3,
      max: 500
    }),
    category: requireNonEmptyString(item.category, `items[${idx}].category`, {
      min: 2,
      max: 60
    }),
    estimatedPrice: Number(
      requirePositiveNumber(item.estimatedPrice, `items[${idx}].estimatedPrice`, {
        min: 0.01,
        max: 10000
      }).toFixed(2)
    ),
    productLink: validateSafeHttpUrl(item.productLink, `items[${idx}].productLink`)
  }));

  const preferences =
    body.preferences && typeof body.preferences === 'object' && !Array.isArray(body.preferences)
      ? {
        favoriteColors: optionalString(body.preferences.favoriteColors, 'favoriteColors', {
          max: 150
        }),
        hobbies: optionalString(body.preferences.hobbies, 'hobbies', { max: 250 }),
        giftStyle: optionalString(body.preferences.giftStyle, 'giftStyle', { max: 150 }),
        avoidances: optionalString(body.preferences.avoidances, 'avoidances', { max: 250 })
      }
      : undefined;

  return { eventId, items, preferences };
}

function validateSaveRestrictionsPayload(body) {
  const eventId = requireNonEmptyString(body.eventId, 'eventId', { min: 2, max: 100 });
  if (!Array.isArray(body.restrictions)) {
    throw createHttpError(400, 'restrictions must be an array.');
  }

  const normalized = [];
  for (let i = 0; i < body.restrictions.length; i++) {
    const entry = body.restrictions[i];
    if (!entry || typeof entry !== 'object') {
      throw createHttpError(400, `restrictions[${i}] must be an object.`);
    }

    const giverId = requireNonEmptyString(
      entry.giverId || entry.userA,
      `restrictions[${i}].giverId`,
      { min: 1, max: 128 }
    );
    const excludedRecipientId = requireNonEmptyString(
      entry.excludedRecipientId || entry.userB,
      `restrictions[${i}].excludedRecipientId`,
      { min: 1, max: 128 }
    );

    if (giverId === excludedRecipientId) {
      throw createHttpError(
        400,
        'Self-exclusion is already enforced automatically and does not need to be added.'
      );
    }

    normalized.push({ giverId, excludedRecipientId });
    if (entry.mutual === true) {
      normalized.push({
        giverId: excludedRecipientId,
        excludedRecipientId: giverId
      });
    }
  }

  return { eventId, restrictions: normalized };
}

function validateEventActionPayload(body) {
  const eventId = requireNonEmptyString(body.eventId, 'eventId', { min: 2, max: 100 });
  return { eventId };
}

function validateWishlistItemPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Wishlist item payload must be an object.');
  }
  return {
    name: requireNonEmptyString(body.name, 'name', { min: 2, max: 120 }),
    description: requireNonEmptyString(body.description, 'description', { min: 3, max: 500 }),
    category: requireNonEmptyString(body.category, 'category', { min: 2, max: 60 }),
    estimatedPrice: Number(
      requirePositiveNumber(body.estimatedPrice, 'estimatedPrice', {
        min: 0.01,
        max: 10000
      }).toFixed(2)
    ),
    productLink: validateSafeHttpUrl(body.productLink, 'productLink')
  };
}

const PROFILE_PHONE_RE = /^[\d\s()+-]{7,20}$/;

function validateUpdateProfilePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Profile payload must be an object.');
  }

  const fullName = requireNonEmptyString(body.fullName, 'Full name', { min: 2, max: 120 });
  const phone = optionalString(body.phone, 'Phone number', { max: 20 });
  if (phone) {
    const digitCount = phone.replace(/\D/g, '').length;
    if (!PROFILE_PHONE_RE.test(phone) || digitCount < 7) {
      throw createHttpError(
        400,
        'Phone number must be 7–20 characters and contain at least 7 digits.'
      );
    }
  }

  let emailNotifications;
  if (body.emailNotifications !== undefined) {
    if (typeof body.emailNotifications !== 'boolean') {
      throw createHttpError(400, 'emailNotifications must be a boolean.');
    }
    emailNotifications = body.emailNotifications;
  }

  let privacyMode;
  if (body.privacyMode !== undefined) {
    if (typeof body.privacyMode !== 'boolean') {
      throw createHttpError(400, 'privacyMode must be a boolean.');
    }
    privacyMode = body.privacyMode;
  }

  let preferences;
  if (body.preferences !== undefined) {
    if (!body.preferences || typeof body.preferences !== 'object' || Array.isArray(body.preferences)) {
      throw createHttpError(400, 'Gift preferences must be an object.');
    }
    preferences = {
      favoriteColors: optionalString(body.preferences.favoriteColors, 'Favorite colors', {
        max: 150
      }),
      hobbies: optionalString(body.preferences.hobbies, 'Hobbies & interests', { max: 250 }),
      giftStyle: optionalString(body.preferences.giftStyle, 'Preferred gift style', {
        max: 150
      }),
      avoidances: optionalString(body.preferences.avoidances, 'Allergies / Avoid', { max: 250 })
    };
  }

  return {
    fullName,
    phone,
    emailNotifications,
    privacyMode,
    preferences
  };
}

function validateDropoutPayload(body) {
  const eventId = requireNonEmptyString(body.eventId, 'eventId', { min: 2, max: 100 });
  const participantId = requireNonEmptyString(body.participantId, 'participantId', {
    min: 1,
    max: 128
  });
  const reason = optionalString(body.reason, 'reason', { max: 300 });
  const regenerate = body.regenerate === undefined ? true : Boolean(body.regenerate);
  return { eventId, participantId, reason, regenerate };
}

module.exports = {
  requireNonEmptyString,
  validateCreateEventPayload,
  validateDropoutPayload,
  validateEventActionPayload,
  validateJoinEventPayload,
  validateSaveRestrictionsPayload,
  validateSaveWishlistPayload,
  validateUpdateEventPayload,
  validateUpdateProfilePayload,
  validateWishlistItemPayload
};
