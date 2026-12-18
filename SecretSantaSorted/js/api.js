/**
 * Secret Santa, Sorted — AWS Backend API & Cognito Integration Layer
 *
 * Architecture:
 *   - AWS Amplify: Frontend static hosting & CI/CD
 *   - Amazon Cognito: User authentication & JWT ID/Access tokens
 *   - API Gateway + AWS Lambda: Backend REST business logic
 *   - Amazon DynamoDB: Persistence for events, wishlists, and assignments
 *
 * IMPORTANT:
 *   - Do NOT invent backend URLs here; replace the clearly marked placeholders
 *     below once Member 2, Member 3, and Member 4 provide the deployed values.
 *   - Passwords and Secret Santa assignments are NEVER stored in localStorage.
 */

'use strict';

/**
 * Configurable AWS environment settings.
 * Backend teammates can override these values in place or inject window.SANTA_CONFIG
 * before js/api.js loads (e.g., via Amplify environment build configuration).
 */
const DEFAULT_API_CONFIG = {
  apiBaseUrl: '<API_GATEWAY_BASE_URL>',
  requestTimeoutMs: 10000,
  cognito: {
    region: '<AWS_REGION>',
    userPoolId: '<COGNITO_USER_POOL_ID>',
    userPoolWebClientId: '<COGNITO_APP_CLIENT_ID>'
  },
  // Placeholder endpoint paths — replace with exact routes from backend API specs.
  endpoints: {
    createEvent: '<CREATE_EVENT_ENDPOINT>',
    joinEvent: '<JOIN_EVENT_ENDPOINT>',
    getEventDetails: '<GET_EVENT_DETAILS_ENDPOINT>',
    listEvents: '<LIST_EVENTS_ENDPOINT>',
    addWishlistItem: '<ADD_WISHLIST_ITEM_ENDPOINT>',
    getWishlist: '<GET_WISHLIST_ENDPOINT>',
    updateWishlistItem: '<UPDATE_WISHLIST_ITEM_ENDPOINT>',
    deleteWishlistItem: '<DELETE_WISHLIST_ITEM_ENDPOINT>',
    getAssignment: '<GET_SECRET_SANTA_ASSIGNMENT_ENDPOINT>',
    getUserProfile: '<GET_USER_PROFILE_ENDPOINT>',
    updateUserProfile: '<UPDATE_USER_PROFILE_ENDPOINT>'
  }
};

const API_CONFIG = {
  ...DEFAULT_API_CONFIG,
  ...(window.SANTA_CONFIG || {}),
  cognito: {
    ...DEFAULT_API_CONFIG.cognito,
    ...((window.SANTA_CONFIG && window.SANTA_CONFIG.cognito) || {})
  },
  endpoints: {
    ...DEFAULT_API_CONFIG.endpoints,
    ...((window.SANTA_CONFIG && window.SANTA_CONFIG.endpoints) || {})
  }
};

/**
 * In-memory Cognito token provider hook (never persisted to localStorage).
 * Member 2 wires Cognito SDK / Amplify Auth.currentSession() here.
 */
let authTokenProvider = async () => null;

/**
 * Checks whether a config value is still an unconfigured placeholder string.
 * @param {string} value
 * @returns {boolean}
 */
function isPlaceholderValue(value) {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  return !trimmed || (trimmed.startsWith('<') && trimmed.endsWith('>'));
}

/**
 * Checks whether both apiBaseUrl and a specific endpoint are configured for live calls.
 * @param {keyof typeof API_CONFIG.endpoints} endpointKey
 * @returns {boolean}
 */
function isLiveEndpointConfigured(endpointKey) {
  return (
    !isPlaceholderValue(API_CONFIG.apiBaseUrl) &&
    !isPlaceholderValue(API_CONFIG.endpoints[endpointKey])
  );
}

/**
 * Checks whether Amazon Cognito settings have been configured.
 * @returns {boolean}
 */
function isCognitoConfigured() {
  return (
    !isPlaceholderValue(API_CONFIG.cognito.region) &&
    !isPlaceholderValue(API_CONFIG.cognito.userPoolId) &&
    !isPlaceholderValue(API_CONFIG.cognito.userPoolWebClientId)
  );
}

/**
 * Resolves a full API URL by combining apiBaseUrl and an endpoint template,
 * substituting any `:param` or `{param}` placeholders safely.
 *
 * @param {string} endpointTemplate
 * @param {Record<string, string>} [pathParams={}]
 * @returns {string}
 */
function buildApiUrl(endpointTemplate, pathParams = {}) {
  let resolvedPath = endpointTemplate;
  Object.entries(pathParams).forEach(([key, val]) => {
    const encoded = encodeURIComponent(String(val));
    resolvedPath = resolvedPath
      .replace(`{${key}}`, encoded)
      .replace(`:${key}`, encoded);
  });

  const base = API_CONFIG.apiBaseUrl.replace(/\/+$/, '');
  const pathPart = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`;
  return `${base}${pathPart}`;
}

/**
 * Shared HTTP request wrapper for API Gateway + AWS Lambda endpoints.
 * Automatically attaches Cognito JWT Bearer tokens (from memory) and enforces timeouts.
 *
 * @param {keyof typeof API_CONFIG.endpoints} endpointKey
 * @param {{
 *   method?: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE',
 *   pathParams?: Record<string, string>,
 *   body?: unknown,
 *   requireAuth?: boolean
 * }} [options={}]
 * @returns {Promise<{ ok: true, mode: 'live'|'placeholder', data: any }>}
 */
async function apiRequest(endpointKey, options = {}) {
  const { method = 'GET', pathParams = {}, body = undefined, requireAuth = true } = options;

  if (!isLiveEndpointConfigured(endpointKey)) {
    return {
      ok: true,
      mode: 'placeholder',
      data: null
    };
  }

  const headers = {
    Accept: 'application/json'
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (requireAuth) {
    const token = await authTokenProvider();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_CONFIG.requestTimeoutMs);

  try {
    const url = buildApiUrl(API_CONFIG.endpoints[endpointKey], pathParams);
    const response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });

    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : await response.text().catch(() => null);

    if (!response.ok) {
      const serverMessage =
        (payload && (payload.message || payload.error)) ||
        `Request failed with status ${response.status}.`;
      throw new Error(serverMessage);
    }

    return {
      ok: true,
      mode: 'live',
      data: payload
    };
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error('Request timed out while contacting the AWS backend. Please try again.');
    }
    throw error instanceof Error
      ? error
      : new Error('An unexpected network error occurred.');
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Reusable AWS Backend & Cognito API functions exposed on window.SantaApi.
 */
window.SantaApi = {
  config: API_CONFIG,

  /**
   * Registers a runtime Cognito JWT provider callback (e.g. Amplify Auth.currentSession).
   * Tokens stay strictly in memory—never written to localStorage.
   * @param {() => Promise<string|null>} providerFn
   */
  setAuthTokenProvider(providerFn) {
    if (typeof providerFn === 'function') {
      authTokenProvider = providerFn;
    }
  },

  /**
   * 1a. User Authentication — Login User (Amazon Cognito)
   * Passwords are used only in-memory for the Cognito handshake and never persisted.
   *
   * Expected Request: { email: string, password: string, rememberMe?: boolean }
   * Expected Response (live): { ok: true, mode: 'live', data: { email: string, sub?: string } }
   *
   * @param {{ email: string, password: string, rememberMe?: boolean }} credentials
   */
  async loginUser(credentials) {
    if (!isCognitoConfigured()) {
      return {
        ok: true,
        mode: 'placeholder',
        data: { email: credentials.email }
      };
    }

    // TODO (Member 2): Connect Amazon Cognito signIn (Amplify Auth.signIn or CognitoIdentityProvider)
    // using credentials.email and credentials.password without persisting the password.
    throw new Error('Amazon Cognito signIn handler is not wired yet.');
  },

  /** Backward-compatible alias for loginUser. */
  async signInUser(credentials) {
    return this.loginUser(credentials);
  },

  /**
   * 1b. User Authentication — Register User (Amazon Cognito)
   * Passwords are used only in-memory for the Cognito sign-up request and never persisted.
   *
   * Expected Request: { fullName: string, email: string, password: string }
   * Expected Response (live): { ok: true, mode: 'live', data: { userSub: string, userConfirmed: boolean } }
   *
   * @param {{ fullName: string, email: string, password: string }} registrationData
   */
  async registerUser(registrationData) {
    if (!isCognitoConfigured()) {
      return {
        ok: true,
        mode: 'placeholder',
        data: {
          fullName: registrationData.fullName,
          email: registrationData.email
        }
      };
    }

    // TODO (Member 2): Connect Amazon Cognito signUp with user attributes { name, email }.
    throw new Error('Amazon Cognito signUp handler is not wired yet.');
  },

  /**
   * 1c. User Authentication — Forgot Password (Amazon Cognito)
   * Expected Request: { email: string }
   * @param {{ email: string }} payload
   */
  async requestPasswordReset(payload) {
    if (!isCognitoConfigured()) {
      return {
        ok: true,
        mode: 'placeholder',
        data: { email: payload.email }
      };
    }

    // TODO (Member 2): Connect Amazon Cognito forgotPassword flow.
    throw new Error('Amazon Cognito forgotPassword handler is not wired yet.');
  },

  /**
   * 1d. User Authentication — Sign Out (Amazon Cognito)
   */
  async signOutUser() {
    if (!isCognitoConfigured()) {
      return { ok: true, mode: 'placeholder', data: null };
    }

    // TODO (Member 2): Connect Amazon Cognito global/local signOut.
    throw new Error('Amazon Cognito signOut handler is not wired yet.');
  },

  /**
   * 2. Create Event (API Gateway -> Lambda -> DynamoDB)
   * Expected Request: { title|name, description?, eventDate|date, exchangeDate?, minBudget?, maxBudget?, budget?, maxParticipants?, location?, group?, notes? }
   * Expected Response (live): Created event object with server-generated eventId & inviteCode.
   * @param {Record<string, unknown>} eventPayload
   */
  async createEvent(eventPayload) {
    return apiRequest('createEvent', {
      method: 'POST',
      body: eventPayload
    });
  },

  /**
   * 3. Join Event (API Gateway -> Lambda -> DynamoDB)
   * Expected Request: { inviteCode: string }
   * Expected Response (live): Joined event summary object.
   * @param {{ inviteCode: string }} joinPayload
   */
  async joinEvent(joinPayload) {
    return apiRequest('joinEvent', {
      method: 'POST',
      body: joinPayload
    });
  },

  /**
   * 4a. Fetch Events (API Gateway -> Lambda -> DynamoDB)
   * Expected Response (live): Array of events hosted or joined by the authenticated user.
   */
  async fetchEvents() {
    return apiRequest('listEvents', { method: 'GET' });
  },

  /** Backward-compatible alias for fetchEvents. */
  async listUserEvents() {
    return this.fetchEvents();
  },

  /**
   * 4b. Get Event Details (API Gateway -> Lambda -> DynamoDB)
   * Expected Response (live): Full event record including organizer, budget, dates, and participants.
   * @param {string} eventId
   */
  async getEventDetails(eventId) {
    return apiRequest('getEventDetails', {
      method: 'GET',
      pathParams: { eventId }
    });
  },

  /**
   * 5a. Add Wishlist Item (API Gateway -> Lambda -> DynamoDB)
   * Expected Request: { name: string, description: string, category: string, estimatedPrice: number, productLink?: string }
   * Expected Response (live): Saved DynamoDB wishlist item ({ userId, giftId, ... }).
   * @param {Record<string, unknown>} itemPayload
   */
  async addWishlist(itemPayload) {
    return apiRequest('addWishlistItem', {
      method: 'POST',
      body: itemPayload
    });
  },

  /** Backward-compatible alias for addWishlist. */
  async addWishlistItem(itemPayload) {
    return this.addWishlist(itemPayload);
  },

  /**
   * 5b. Update Wishlist Item (API Gateway -> Lambda -> DynamoDB)
   * @param {string} giftId
   * @param {Record<string, unknown>} updates
   */
  async updateWishlistItem(giftId, updates) {
    return apiRequest('updateWishlistItem', {
      method: 'PUT',
      pathParams: { giftId },
      body: updates
    });
  },

  /**
   * 5c. Delete Wishlist Item (API Gateway -> Lambda -> DynamoDB)
   * @param {string} giftId
   */
  async deleteWishlistItem(giftId) {
    return apiRequest('deleteWishlistItem', {
      method: 'DELETE',
      pathParams: { giftId }
    });
  },

  /**
   * 6. Fetch Wishlist (API Gateway -> Lambda -> DynamoDB)
   * Expected Response (live): Array of wishlist items belonging to the authenticated user.
   */
  async fetchWishlist() {
    return apiRequest('getWishlist', { method: 'GET' });
  },

  /** Backward-compatible alias for fetchWishlist. */
  async getWishlist() {
    return this.fetchWishlist();
  },

  /**
   * 7. Fetch Secret Santa Assignment (API Gateway + Cognito JWT -> Lambda -> DynamoDB)
   * Must return ONLY the authenticated participant's single assignment.
   * Never persisted in localStorage.
   *
   * Expected Response (live): { eventId, eventName, exchangeDate, recipient: { fullName, initials, budgetRange, wishlist, preferences } }
   * @param {string} eventId
   */
  async fetchSecretSantaAssignment(eventId) {
    return apiRequest('getAssignment', {
      method: 'GET',
      pathParams: { eventId }
    });
  },

  /** Backward-compatible alias for fetchSecretSantaAssignment. */
  async getSecretSantaAssignment(eventId) {
    return this.fetchSecretSantaAssignment(eventId);
  },

  /**
   * 8a. Get User Profile (Amazon Cognito / Lambda)
   * Expected Response (live): { sub, fullName, email, phone?, emailNotifications?, privacyMode? }
   */
  async getUserProfile() {
    return apiRequest('getUserProfile', { method: 'GET' });
  },

  /**
   * 8b. Update User Profile (Amazon Cognito / Lambda)
   * Expected Request: { fullName: string, email: string, phone?: string }
   * Expected Response (live): Updated profile object.
   * @param {{ fullName: string, email: string, phone?: string }} profileUpdates
   */
  async updateProfile(profileUpdates) {
    return apiRequest('updateUserProfile', {
      method: 'PUT',
      body: profileUpdates
    });
  },

  /** Backward-compatible alias for updateProfile. */
  async updateUserProfile(profileUpdates) {
    return this.updateProfile(profileUpdates);
  }
};
