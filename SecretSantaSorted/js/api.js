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
 *   - Backend REST calls use API Gateway in production or localApiBaseUrl (http://127.0.0.1:4500) locally.
 *   - Passwords, tokens, and Secret Santa assignments are NEVER stored in localStorage.
 */

'use strict';

/**
 * Configurable AWS environment settings.
 * Backend teammates can override these values in place or inject window.SANTA_CONFIG
 * before js/api.js loads (e.g., via Amplify environment build configuration).
 */
const DEFAULT_API_CONFIG = {
  apiBaseUrl: 'https://zask0e5xp8.execute-api.eu-north-1.amazonaws.com',
  localApiBaseUrl: 'http://127.0.0.1:4500',
  requestTimeoutMs: 10000,
  cognito: {
    region: 'eu-north-1',
    userPoolId: 'eu-north-1_9uNLbPI4k',
    userPoolWebClientId: '5pv9vtlh34k8ikmu0a2ht9om5e',
    domain: 'https://eu-north-19unlbpi4k.auth.eu-north-1.amazoncognito.com',
    redirectSignIn: 'http://localhost:5500/index.html',
    redirectSignOut: 'http://localhost:5500/index.html',
    scopes: ['openid', 'email', 'profile']
  },
  endpoints: {
    createEvent: '/events',
    joinEvent: '/events/join',
    getEventDetails: '/events/{eventId}',
    updateEvent: '/events/{eventId}',
    getEventParticipants: '/events/{eventId}/participants',
    listEvents: '/events',
    saveWishlist: '/wishlist',
    addWishlistItem: '/wishlist',
    getWishlist: '/wishlist/{eventId}',
    updateWishlistItem: '/wishlist/{eventId}/{giftId}',
    deleteWishlistItem: '/wishlist/{eventId}/{giftId}',
    getRestrictions: '/restrictions?eventId={eventId}',
    saveRestrictions: '/restrictions',
    generateAssignments: '/assignments/generate',
    getAssignment: '/assignments/me?eventId={eventId}',
    dropoutParticipant: '/participants/dropout',
    getUserProfile: '/profile',
    updateUserProfile: '/profile'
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

const PKCE_TX_STORAGE_KEY = 'santa_cognito_pkce_tx';
const AUTH_SESSION_STORAGE_KEY = 'santa_cognito_session';
const PKCE_TX_TTL_MS = 15 * 60 * 1000;
const SESSION_EXPIRY_BUFFER_MS = 30 * 1000;

let inMemorySession = null;
let lastSessionExpiredNotice = false;
let inFlightSessionPromise = null;

/**
 * In-memory / session-backed Cognito JWT provider callback (never written to localStorage).
 */
let authTokenProvider = async () => {
  const session = await ensureValidSession();
  return session ? session.idToken || session.accessToken || null : null;
};

/**
 * Checks whether Amazon Cognito Managed Login settings have been configured.
 * @returns {boolean}
 */
function isManagedLoginConfigured() {
  return (
    isCognitoConfigured() &&
    !isPlaceholderValue(API_CONFIG.cognito.domain) &&
    !isPlaceholderValue(API_CONFIG.cognito.redirectSignIn) &&
    !isPlaceholderValue(API_CONFIG.cognito.redirectSignOut)
  );
}

/**
 * Encodes a byte array as URL-safe base64 without padding.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function toBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Generates a cryptographically random URL-safe string.
 * @param {number} [byteLength=48]
 * @returns {string}
 */
function generateRandomUrlToken(byteLength = 48) {
  if (!window.crypto || typeof window.crypto.getRandomValues !== 'function') {
    throw new Error('Secure random generator is unavailable in this browser.');
  }
  const bytes = new Uint8Array(byteLength);
  window.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/**
 * Computes the PKCE S256 code_challenge from a code_verifier.
 * @param {string} codeVerifier
 * @returns {Promise<string>}
 */
async function computePkceChallenge(codeVerifier) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error(
      'Web Crypto API is required for PKCE. Open this site over http://localhost:5500 or HTTPS.'
    );
  }
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await window.crypto.subtle.digest('SHA-256', encoded);
  return toBase64Url(new Uint8Array(digest));
}

/**
 * Decodes a JWT payload safely as UTF-8 JSON.
 * @param {string} token
 * @returns {Record<string, any>|null}
 */
function decodeJwtPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * Validates Cognito ID token claims (required audience, issuer, expiration, token_use, and nonce).
 * @param {string} idToken
 * @param {string|null} [expectedNonce=null]
 * @returns {Record<string, any>}
 */
function validateIdTokenClaims(idToken, expectedNonce = null) {
  const claims = decodeJwtPayload(idToken);
  if (!claims || typeof claims !== 'object') {
    throw new Error('Invalid ID token returned by Cognito.');
  }

  const expectedClientId = API_CONFIG.cognito.userPoolWebClientId;
  const expectedIssuer = `https://cognito-idp.${API_CONFIG.cognito.region}.amazonaws.com/${API_CONFIG.cognito.userPoolId}`;

  if (typeof claims.aud !== 'string' || !claims.aud || claims.aud !== expectedClientId) {
    throw new Error('ID token audience mismatch.');
  }
  if (typeof claims.iss !== 'string' || !claims.iss || claims.iss !== expectedIssuer) {
    throw new Error('ID token issuer mismatch.');
  }
  if (claims.token_use !== undefined && claims.token_use !== 'id') {
    throw new Error('Cognito authentication requires an ID token.');
  }
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) {
    throw new Error('Authentication token has expired.');
  }
  if (expectedNonce && (typeof claims.nonce !== 'string' || claims.nonce !== expectedNonce)) {
    throw new Error('Authentication nonce mismatch.');
  }

  return claims;
}

/**
 * Validates that a post-login redirect target stays on a safe relative HTML path.
 * @param {string|null|undefined} target
 * @returns {string|null}
 */
function sanitizePostLoginRedirect(target) {
  if (!target || typeof target !== 'string') return null;
  const trimmed = target.trim();
  if (!trimmed || trimmed.startsWith('//') || /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    return null;
  }
  const clean = trimmed.replace(/^\/+/, '');
  if (!/^[a-zA-Z0-9_-]+\.html([?#].*)?$/.test(clean)) {
    return null;
  }
  return clean;
}

/**
 * Reads the tab-scoped session from memory or sessionStorage (never localStorage).
 * @returns {any|null}
 */
function readStoredSession() {
  if (inMemorySession) return inMemorySession;
  try {
    const raw = window.sessionStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    inMemorySession = parsed;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Persists the current session in memory and tab-scoped sessionStorage (never localStorage).
 * @param {any} session
 */
function writeStoredSession(session) {
  inMemorySession = session;
  lastSessionExpiredNotice = false;
  try {
    window.sessionStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Continue with in-memory session if sessionStorage is unavailable.
  }
}

/**
 * Clears active authentication session and transient PKCE transaction state.
 */
function clearStoredSession() {
  inMemorySession = null;
  try {
    window.sessionStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    window.sessionStorage.removeItem(PKCE_TX_STORAGE_KEY);
  } catch {
    // Ignore storage errors on cleanup.
  }
}

/**
 * Checks whether a session is expired or within the clock-skew buffer.
 * @param {any} session
 * @returns {boolean}
 */
function isSessionExpired(session) {
  if (!session || typeof session.expiresAt !== 'number') return true;
  return Date.now() >= session.expiresAt - SESSION_EXPIRY_BUFFER_MS;
}

/**
 * Extracts normalized user profile fields from Cognito JWT claims or userInfo.
 * @param {Record<string, any>} claims
 * @returns {{ sub: string, email: string, name: string, emailVerified: boolean }}
 */
function extractUserFromClaims(claims) {
  const email = String(claims.email || claims['cognito:username'] || '').trim();
  const fullName = String(
    claims.name ||
      [claims.given_name, claims.family_name].filter(Boolean).join(' ') ||
      claims['cognito:username'] ||
      email.split('@')[0] ||
      'Santa User'
  ).trim();

  return {
    sub: String(claims.sub || ''),
    email,
    name: fullName,
    emailVerified: Boolean(claims.email_verified)
  };
}

/**
 * Fetches /oauth2/userInfo when additional user attributes (such as email) are needed.
 * @param {string} accessToken
 * @returns {Promise<Record<string, any>|null>}
 */
async function fetchCognitoUserInfo(accessToken) {
  if (!accessToken || !isManagedLoginConfigured()) return null;
  const domain = API_CONFIG.cognito.domain.replace(/\/+$/, '');
  const response = await fetch(`${domain}/oauth2/userInfo`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    }
  });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

/**
 * Attempts to refresh Cognito tokens directly using AWS Cognito REFRESH_TOKEN_AUTH without a client secret.
 * Requires a fresh, valid ID token in the refresh response; otherwise clears the session.
 * @param {string} refreshToken
 * @returns {Promise<any|null>}
 */
async function refreshCognitoTokens(refreshToken) {
  if (!refreshToken || !isCognitoConfigured()) {
    clearStoredSession();
    return null;
  }

  try {
    const response = await cognitoIdpRequest('InitiateAuth', {
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: API_CONFIG.cognito.userPoolWebClientId,
      AuthParameters: {
        REFRESH_TOKEN: refreshToken
      }
    });

    const authResult = response && response.AuthenticationResult;
    if (!authResult || typeof authResult.IdToken !== 'string' || !authResult.IdToken) {
      clearStoredSession();
      lastSessionExpiredNotice = true;
      return null;
    }

    const claims = validateIdTokenClaims(authResult.IdToken);
    const user = extractUserFromClaims(claims);
    const expiresInSec = Number(authResult.ExpiresIn || 3600);
    const claimExpMs = typeof claims.exp === 'number' ? claims.exp * 1000 : 0;
    const expiresAt = claimExpMs || Date.now() + expiresInSec * 1000;

    const refreshedSession = {
      idToken: authResult.IdToken,
      accessToken: authResult.AccessToken || '',
      refreshToken: authResult.RefreshToken || refreshToken,
      rememberMe: true,
      tokenType: authResult.TokenType || 'Bearer',
      expiresAt,
      user
    };

    writeStoredSession(refreshedSession);
    return refreshedSession;
  } catch {
    clearStoredSession();
    lastSessionExpiredNotice = true;
    return null;
  }
}

/**
 * Returns a valid (non-expired) Cognito session, refreshing if possible.
 * Clears expired sessions cleanly and sets a one-time expiry flag.
 * @returns {Promise<any|null>}
 */
async function ensureValidSession() {
  if (inFlightSessionPromise) {
    return inFlightSessionPromise;
  }

  inFlightSessionPromise = (async () => {
    const session = readStoredSession();
    if (!session) return null;

    let validUnexpired = false;
    if (!isSessionExpired(session) && typeof session.idToken === 'string' && session.idToken) {
      try {
        validateIdTokenClaims(session.idToken);
        validUnexpired = true;
      } catch {
        validUnexpired = false;
      }
    }

    if (validUnexpired) {
      return session;
    }

    if (session.refreshToken) {
      const refreshed = await refreshCognitoTokens(session.refreshToken);
      if (refreshed && !isSessionExpired(refreshed)) {
        return refreshed;
      }
    }

    clearStoredSession();
    lastSessionExpiredNotice = true;
    return null;
  })();

  try {
    return await inFlightSessionPromise;
  } finally {
    inFlightSessionPromise = null;
  }
}

/**
 * Builds the Cognito Managed Login authorize URL with PKCE S256 parameters.
 * @param {{ loginHint?: string, postLoginRedirect?: string }} [options={}]
 * @returns {Promise<string>}
 */
async function buildManagedLoginUrl(options = {}) {
  if (!isManagedLoginConfigured()) {
    throw new Error('Amazon Cognito Managed Login configuration is incomplete.');
  }

  const redirectUrl = new URL(API_CONFIG.cognito.redirectSignIn);
  if (
    typeof window !== 'undefined' &&
    window.location &&
    window.location.hostname === '127.0.0.1' &&
    redirectUrl.hostname === 'localhost'
  ) {
    throw new Error(
      `Open this site at ${redirectUrl.origin} instead of http://127.0.0.1:${window.location.port || '5500'} so Cognito callback session state matches.`
    );
  }

  const codeVerifier = generateRandomUrlToken(48);
  const codeChallenge = await computePkceChallenge(codeVerifier);
  const state = generateRandomUrlToken(24);
  const nonce = generateRandomUrlToken(24);
  const postLoginRedirect = sanitizePostLoginRedirect(options.postLoginRedirect);

  const tx = {
    codeVerifier,
    state,
    nonce,
    postLoginRedirect,
    rememberMe: options.rememberMe !== false,
    createdAt: Date.now()
  };

  window.sessionStorage.setItem(PKCE_TX_STORAGE_KEY, JSON.stringify(tx));

  const domain = API_CONFIG.cognito.domain.replace(/\/+$/, '');
  const scopes = Array.isArray(API_CONFIG.cognito.scopes)
    ? API_CONFIG.cognito.scopes.join(' ')
    : 'openid email profile';

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: API_CONFIG.cognito.userPoolWebClientId,
    redirect_uri: API_CONFIG.cognito.redirectSignIn,
    scope: scopes,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: codeChallenge
  });

  if (options.loginHint) {
    params.set('login_hint', String(options.loginHint).trim());
  }

  const flowPath =
    options.flow === 'signup'
      ? '/signup'
      : options.flow === 'forgotPassword'
        ? '/forgotPassword'
        : '/oauth2/authorize';

  return `${domain}${flowPath}?${params.toString()}`;
}

/**
 * Calls public Amazon Cognito User Pool JSON-RPC endpoints (SignUp, ConfirmSignUp, ResendConfirmationCode)
 * without any client secret.
 * @param {string} targetAction
 * @param {Record<string, unknown>} payload
 * @returns {Promise<Record<string, any>>}
 */
async function cognitoIdpRequest(targetAction, payload) {
  if (!isCognitoConfigured()) {
    throw createApiError('Amazon Cognito configuration is incomplete.', 'UNCONFIGURED_COGNITO');
  }

  const endpoint = `https://cognito-idp.${API_CONFIG.cognito.region}.amazonaws.com/`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-amz-json-1.1',
      'X-Amz-Target': `AWSCognitoIdentityProviderService.${targetAction}`
    },
    body: JSON.stringify(payload)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const rawType = String((data && (data.__type || data.code)) || 'CognitoError');
    const code = rawType.includes('#') ? rawType.split('#').pop() : rawType;
    const message =
      (data && data.message) || `Amazon Cognito ${targetAction} failed (status ${response.status}).`;
    throw createApiError(message, code, response.status);
  }

  return data;
}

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
 * Resolves the active API base URL from explicit config or local development host.
 * Production deployments must provide apiBaseUrl via window.SANTA_CONFIG; local URLs
 * are only used automatically when browsing from localhost or 127.0.0.1.
 * @returns {string}
 */
function resolveApiBaseUrl() {
  const explicitOverride =
    typeof window !== 'undefined' && window.SANTA_CONFIG && window.SANTA_CONFIG.apiBaseUrl;
  if (explicitOverride !== undefined && String(explicitOverride).trim() !== '') {
    return String(explicitOverride).trim();
  }

  const host =
    typeof window !== 'undefined' && window.location ? String(window.location.hostname || '') : '';
  if ((host === 'localhost' || host === '127.0.0.1') && !isPlaceholderValue(API_CONFIG.localApiBaseUrl)) {
    return API_CONFIG.localApiBaseUrl;
  }

  return API_CONFIG.apiBaseUrl;
}

/**
 * Checks whether both an API base URL and a specific endpoint are configured for live calls.
 * @param {keyof typeof API_CONFIG.endpoints} endpointKey
 * @returns {boolean}
 */
function isLiveEndpointConfigured(endpointKey) {
  return (
    !isPlaceholderValue(resolveApiBaseUrl()) &&
    !isPlaceholderValue(API_CONFIG.endpoints[endpointKey])
  );
}

/**
 * Creates an Error carrying HTTP status and machine-readable code for UI propagation.
 */
function createApiError(message, code = 'API_ERROR', statusCode = 0, details = undefined) {
  const err = new Error(message);
  err.code = code;
  if (statusCode) err.statusCode = statusCode;
  if (details !== undefined) err.details = details;
  return err;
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

  const base = resolveApiBaseUrl().replace(/\/+$/, '');
  const pathPart = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`;
  return `${base}${pathPart}`;
}

/**
 * Shared HTTP request wrapper for API Gateway + AWS Lambda endpoints.
 * Automatically attaches Cognito JWT Bearer tokens (from memory) and enforces timeouts.
 * Never returns synthetic success when endpoints are unconfigured or unreachable.
 *
 * @param {keyof typeof API_CONFIG.endpoints} endpointKey
 * @param {{
 *   method?: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE',
 *   pathParams?: Record<string, string>,
 *   body?: unknown,
 *   requireAuth?: boolean
 * }} [options={}]
 * @returns {Promise<{ ok: true, mode: 'live', data: any }>}
 */
async function apiRequest(endpointKey, options = {}) {
  const { method = 'GET', pathParams = {}, body = undefined, requireAuth = true } = options;

  const baseUrl = resolveApiBaseUrl();
  if (isPlaceholderValue(baseUrl)) {
    throw createApiError(
      'Backend API URL is not configured. Configure API Gateway or run the local backend at http://127.0.0.1:4500.',
      'UNCONFIGURED_API'
    );
  }

  const endpointTemplate = API_CONFIG.endpoints[endpointKey];
  if (isPlaceholderValue(endpointTemplate)) {
    throw createApiError(
      `Backend API endpoint "${String(endpointKey)}" is not configured.`,
      'UNCONFIGURED_ENDPOINT'
    );
  }

  const headers = {
    Accept: 'application/json'
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (requireAuth) {
    const token = await authTokenProvider();
    if (!token) {
      throw createApiError(
        'Your authentication session is missing or expired. Please sign in again.',
        'UNAUTHORIZED',
        401
      );
    }
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_CONFIG.requestTimeoutMs);

  try {
    const url = buildApiUrl(endpointTemplate, pathParams);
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
      throw createApiError(
        serverMessage,
        (payload && payload.error) || `HTTP_${response.status}`,
        response.status,
        payload && payload.details
      );
    }

    return {
      ok: true,
      mode: 'live',
      data: payload
    };
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw createApiError(
        'Request timed out while contacting the backend server. Please try again.',
        'REQUEST_TIMEOUT'
      );
    }
    if (error instanceof Error && (error.code || error.statusCode)) {
      throw error;
    }
    throw createApiError(
      (error && error.message) ||
        'Unable to reach the backend server. Make sure the backend server is running and try again.',
      'NETWORK_ERROR'
    );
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
   * 1a. User Authentication — Direct Sign-In via Amazon Cognito InitiateAuth (USER_AUTH / PASSWORD challenge)
   * Authenticates directly inside the website without redirecting to Cognito Hosted UI.
   * Passwords are never persisted in browser storage or logged.
   *
   * @param {{ email?: string, password?: string, rememberMe?: boolean, postLoginRedirect?: string }} [credentials={}]
   */
  async loginUser(credentials = {}) {
    if (!isCognitoConfigured()) {
      throw createApiError('Amazon Cognito configuration is incomplete.', 'UNCONFIGURED_COGNITO');
    }

    const email = String(credentials.email || '').trim();
    const password = String(credentials.password || '');
    if (!email || !password) {
      throw createApiError('Email address and password are required to sign in.', 'VALIDATION_ERROR', 400);
    }

    const response = await cognitoIdpRequest('InitiateAuth', {
      AuthFlow: 'USER_AUTH',
      ClientId: API_CONFIG.cognito.userPoolWebClientId,
      AuthParameters: {
        USERNAME: email,
        PASSWORD: password,
        PREFERRED_CHALLENGE: 'PASSWORD'
      }
    });

    const authResult = response && response.AuthenticationResult;
    if (!authResult) {
      if (response && response.ChallengeName) {
        throw createApiError(
          `Additional verification challenge required (${response.ChallengeName}).`,
          'CHALLENGE_REQUIRED',
          403
        );
      }
      throw createApiError('Authentication did not return Cognito tokens.', 'AUTH_FAILED', 401);
    }

    if (typeof authResult.IdToken !== 'string' || !authResult.IdToken) {
      throw createApiError('Cognito authentication response did not include an ID token.', 'AUTH_FAILED', 401);
    }

    const claims = validateIdTokenClaims(authResult.IdToken);
    const user = extractUserFromClaims(claims);
    const expiresInSec = Number(authResult.ExpiresIn || 3600);
    const claimExpMs = typeof claims.exp === 'number' ? claims.exp * 1000 : 0;
    const expiresAt = claimExpMs || Date.now() + expiresInSec * 1000;
    const rememberSession = credentials.rememberMe !== false;

    const session = {
      idToken: authResult.IdToken,
      accessToken: authResult.AccessToken || '',
      refreshToken: rememberSession ? authResult.RefreshToken || '' : '',
      rememberMe: rememberSession,
      tokenType: authResult.TokenType || 'Bearer',
      expiresAt,
      user
    };

    writeStoredSession(session);

    return {
      ok: true,
      mode: 'cognito',
      data: {
        session,
        redirectTo: sanitizePostLoginRedirect(credentials.postLoginRedirect) || 'dashboard.html'
      }
    };
  },

  /** Backward-compatible alias for loginUser. */
  async signInUser(credentials) {
    return this.loginUser(credentials);
  },

  /**
   * Starts Cognito Managed Login explicitly (for login/navbar triggers).
   * @param {{ loginHint?: string, postLoginRedirect?: string }} [options={}]
   */
  async startManagedLogin(options = {}) {
    const authorizeUrl = await buildManagedLoginUrl(options);
    window.location.assign(authorizeUrl);
    return authorizeUrl;
  },

  /**
   * Starts Cognito Managed Sign-Up directly on Cognito's /signup endpoint with PKCE.
   * @param {{ loginHint?: string, postLoginRedirect?: string }} [options={}]
   */
  async startManagedSignup(options = {}) {
    const signupUrl = await buildManagedLoginUrl({ ...options, flow: 'signup' });
    window.location.assign(signupUrl);
    return signupUrl;
  },

  /**
   * Processes the OAuth 2.0 authorization callback on index.html and exchanges
   * the authorization code for tokens using PKCE code_verifier.
   * @returns {Promise<{ handled: boolean, session: any|null, postLoginRedirect?: string|null }>}
   */
  async handleOAuthCallback() {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const oauthError = url.searchParams.get('error');
    const oauthErrorDesc = url.searchParams.get('error_description');

    if (!code && !oauthError) {
      const existingSession = await ensureValidSession();
      return { handled: false, session: existingSession, postLoginRedirect: null };
    }

    // Clean OAuth parameters from the browser address bar immediately.
    const cleanUrl = `${url.pathname}${url.hash || ''}`;
    window.history.replaceState({}, document.title, cleanUrl);

    if (oauthError) {
      clearStoredSession();
      throw new Error(oauthErrorDesc || `Cognito sign-in failed (${oauthError}).`);
    }

    let rawTx = null;
    try {
      rawTx = window.sessionStorage.getItem(PKCE_TX_STORAGE_KEY);
      window.sessionStorage.removeItem(PKCE_TX_STORAGE_KEY);
    } catch {
      rawTx = null;
    }

    if (!rawTx) {
      throw new Error('Missing PKCE verification state. Please try signing in again.');
    }

    let tx = null;
    try {
      tx = JSON.parse(rawTx);
    } catch {
      throw new Error('Corrupted PKCE state. Please try signing in again.');
    }

    if (!tx || !tx.codeVerifier || !tx.state || tx.state !== state) {
      throw new Error('OAuth state validation failed. Please sign in again.');
    }
    if (typeof tx.createdAt !== 'number' || Date.now() - tx.createdAt > PKCE_TX_TTL_MS) {
      throw new Error('Sign-in request expired. Please try signing in again.');
    }

    const domain = API_CONFIG.cognito.domain.replace(/\/+$/, '');
    const tokenParams = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: API_CONFIG.cognito.userPoolWebClientId,
      code,
      redirect_uri: API_CONFIG.cognito.redirectSignIn,
      code_verifier: tx.codeVerifier
    });

    const response = await fetch(`${domain}/oauth2/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: tokenParams.toString()
    });

    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) {
      clearStoredSession();
      const errMsg =
        (payload && (payload.error_description || payload.error || payload.message)) ||
        `Token exchange failed (status ${response.status}).`;
      throw new Error(errMsg);
    }

    if (typeof payload.id_token !== 'string' || !payload.id_token) {
      clearStoredSession();
      throw new Error('Cognito token response did not include an ID token.');
    }

    let claims;
    try {
      claims = validateIdTokenClaims(payload.id_token, tx.nonce);
    } catch (err) {
      clearStoredSession();
      throw err;
    }

    let user = extractUserFromClaims(claims);
    if (!user.email && payload.access_token) {
      const userInfo = await fetchCognitoUserInfo(payload.access_token);
      if (userInfo) {
        user = extractUserFromClaims({ ...claims, ...userInfo });
      }
    }

    const expiresInSec = Number(payload.expires_in || 3600);
    const claimExpMs = typeof claims.exp === 'number' ? claims.exp * 1000 : 0;
    const expiresAt = claimExpMs || Date.now() + expiresInSec * 1000;

    const rememberSession = tx.rememberMe !== false;

    const session = {
      idToken: payload.id_token || '',
      accessToken: payload.access_token || '',
      refreshToken: rememberSession ? payload.refresh_token || '' : '',
      rememberMe: rememberSession,
      tokenType: payload.token_type || 'Bearer',
      expiresAt,
      user
    };

    writeStoredSession(session);

    return {
      handled: true,
      session,
      postLoginRedirect: sanitizePostLoginRedirect(tx.postLoginRedirect)
    };
  },

  /**
   * Returns the current valid Cognito session (or null if unauthenticated / expired).
   */
  async getAuthSession() {
    return ensureValidSession();
  },

  /**
   * Synchronous check for an active, unexpired session in the current tab.
   */
  getActiveSessionSync() {
    const session = readStoredSession();
    if (!session || isSessionExpired(session)) return null;
    return session;
  },

  /**
   * Validates that a post-login redirect target stays on a safe relative HTML path.
   * @param {string|null|undefined} target
   * @returns {string|null}
   */
  sanitizeRedirectTarget(target) {
    return sanitizePostLoginRedirect(target);
  },

  /**
   * Consumes whether a previous session expired on check.
   */
  consumeSessionExpiredFlag() {
    const flag = lastSessionExpiredNotice;
    lastSessionExpiredNotice = false;
    return flag;
  },

  /**
   * 1b. User Authentication — Register User directly via Amazon Cognito SignUp API (public client, no secret)
   * Passwords are never persisted client-side.
   *
   * @param {{ fullName?: string, email?: string, password?: string }} [registrationData={}]
   */
  async registerUser(registrationData = {}) {
    if (!isCognitoConfigured()) {
      throw createApiError('Amazon Cognito configuration is incomplete.', 'UNCONFIGURED_COGNITO');
    }

    const email = String(registrationData.email || '').trim();
    const fullName = String(registrationData.fullName || '').trim();
    const password = String(registrationData.password || '');

    if (!email || !password) {
      throw createApiError('Email address and password are required to register.', 'VALIDATION_ERROR', 400);
    }

    const userAttributes = [{ Name: 'email', Value: email }];
    if (fullName) {
      userAttributes.push({ Name: 'name', Value: fullName });
    }

    const response = await cognitoIdpRequest('SignUp', {
      ClientId: API_CONFIG.cognito.userPoolWebClientId,
      Username: email,
      Password: password,
      UserAttributes: userAttributes
    });

    return {
      ok: true,
      mode: 'cognito',
      data: {
        userConfirmed: Boolean(response.UserConfirmed),
        userSub: response.UserSub || '',
        codeDeliveryDetails: response.CodeDeliveryDetails || null,
        email,
        fullName
      }
    };
  },

  /**
   * Confirms a newly registered Cognito user using Cognito's email verification code.
   * @param {{ email: string, code: string }} payload
   */
  async confirmSignUp({ email, code }) {
    const cleanEmail = String(email || '').trim();
    const cleanCode = String(code || '').trim();
    await cognitoIdpRequest('ConfirmSignUp', {
      ClientId: API_CONFIG.cognito.userPoolWebClientId,
      Username: cleanEmail,
      ConfirmationCode: cleanCode
    });
    return { ok: true, mode: 'cognito', data: { email: cleanEmail, confirmed: true } };
  },

  /**
   * Resends the Cognito email verification code for an unconfirmed registration.
   * @param {{ email: string }} payload
   */
  async resendConfirmationCode({ email }) {
    const cleanEmail = String(email || '').trim();
    const data = await cognitoIdpRequest('ResendConfirmationCode', {
      ClientId: API_CONFIG.cognito.userPoolWebClientId,
      Username: cleanEmail
    });
    return {
      ok: true,
      mode: 'cognito',
      data: { email: cleanEmail, codeDeliveryDetails: data.CodeDeliveryDetails || null }
    };
  },

  /**
   * 1c. User Authentication — Send Password Reset Code directly via Cognito ForgotPassword
   * @param {{ email?: string }} [payload={}]
   */
  async requestPasswordReset(payload = {}) {
    const cleanEmail = String(payload.email || '').trim();
    if (!cleanEmail) {
      throw createApiError('Please enter your registered email address.', 'VALIDATION_ERROR', 400);
    }

    const data = await cognitoIdpRequest('ForgotPassword', {
      ClientId: API_CONFIG.cognito.userPoolWebClientId,
      Username: cleanEmail
    });

    return {
      ok: true,
      mode: 'cognito',
      data: {
        email: cleanEmail,
        codeDeliveryDetails: data.CodeDeliveryDetails || null
      }
    };
  },

  /**
   * Confirms a new password directly via Cognito ConfirmForgotPassword.
   * @param {{ email: string, code: string, newPassword: string }} payload
   */
  async confirmPasswordReset({ email, code, newPassword }) {
    const cleanEmail = String(email || '').trim();
    const cleanCode = String(code || '').trim();
    const cleanPassword = String(newPassword || '');

    if (!cleanEmail || !cleanCode || !cleanPassword) {
      throw createApiError(
        'Email, verification code, and new password are required.',
        'VALIDATION_ERROR',
        400
      );
    }

    await cognitoIdpRequest('ConfirmForgotPassword', {
      ClientId: API_CONFIG.cognito.userPoolWebClientId,
      Username: cleanEmail,
      ConfirmationCode: cleanCode,
      Password: cleanPassword
    });

    return {
      ok: true,
      mode: 'cognito',
      data: { email: cleanEmail, reset: true }
    };
  },

  /**
   * 1d. User Authentication — Direct Sign Out (clears session, attempts Cognito GlobalSignOut, redirects to login.html)
   */
  async signOutUser() {
    const activeSession = readStoredSession();
    const accessToken = activeSession && activeSession.accessToken ? activeSession.accessToken : '';
    clearStoredSession();

    if (accessToken && isCognitoConfigured()) {
      try {
        await cognitoIdpRequest('GlobalSignOut', { AccessToken: accessToken });
      } catch {
        // Ignore network/expired-token revocation errors after clearing local session.
      }
    }

    window.location.assign('login.html');
    return { ok: true, mode: 'redirect', data: { logoutUrl: 'login.html' } };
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
   * 4b-update. Update Event Details (API Gateway -> Lambda -> DynamoDB)
   * Organizer-only operation. Enforces validation and post-draw field restrictions.
   * @param {string} eventId
   * @param {Record<string, unknown>} eventUpdates
   */
  async updateEvent(eventId, eventUpdates) {
    if (!eventId) {
      throw createApiError('An eventId is required to update an event.', 'VALIDATION_ERROR', 400);
    }
    return apiRequest('updateEvent', {
      method: 'PUT',
      pathParams: { eventId },
      body: eventUpdates
    });
  },

  /**
   * 4c. Get Event Participants (API Gateway -> Lambda -> DynamoDB)
   * Expected Response (live): { eventId, organizerId, participants: [...] }
   * @param {string} eventId
   */
  async getEventParticipants(eventId) {
    return apiRequest('getEventParticipants', {
      method: 'GET',
      pathParams: { eventId }
    });
  },

  /**
   * 5a. Save Wishlist for Event (API Gateway -> Lambda -> DynamoDB)
   * Expected Request: { eventId, items: [...], preferences? }
   * Expected Response (live): { message, wishlist: { eventId, userId, items, preferences } }
   * @param {string} eventId
   * @param {Array<Record<string, unknown>>} items
   * @param {Record<string, unknown>} [preferences]
   */
  async saveWishlist(eventId, items, preferences) {
    const body = { eventId, items };
    if (preferences !== undefined) {
      body.preferences = preferences;
    }
    return apiRequest('saveWishlist', {
      method: 'POST',
      body
    });
  },

  /**
   * Backward-compatible alias for saving wishlist items.
   * Accepts either `(payloadWithEventIdAndItems)` or `(eventId, items, preferences)`.
   */
  async addWishlist(eventIdOrPayload, items, preferences) {
    if (eventIdOrPayload && typeof eventIdOrPayload === 'object') {
      return apiRequest('addWishlistItem', {
        method: 'POST',
        body: eventIdOrPayload
      });
    }
    return this.saveWishlist(eventIdOrPayload, items, preferences);
  },

  /** Backward-compatible alias for addWishlist. */
  async addWishlistItem(eventIdOrPayload, items, preferences) {
    return this.addWishlist(eventIdOrPayload, items, preferences);
  },

  /**
   * 5b. Update Wishlist Item (API Gateway -> Lambda -> DynamoDB)
   * @param {string} eventId
   * @param {string} giftId
   * @param {Record<string, unknown>} updates
   */
  async updateWishlistItem(eventId, giftId, updates) {
    return apiRequest('updateWishlistItem', {
      method: 'PUT',
      pathParams: { eventId, giftId },
      body: updates
    });
  },

  /**
   * 5c. Delete Wishlist Item (API Gateway -> Lambda -> DynamoDB)
   * @param {string} eventId
   * @param {string} giftId
   */
  async deleteWishlistItem(eventId, giftId) {
    return apiRequest('deleteWishlistItem', {
      method: 'DELETE',
      pathParams: { eventId, giftId }
    });
  },

  /**
   * 6. Fetch Wishlist for an Event (API Gateway -> Lambda -> DynamoDB)
   * Expected Response (live): { eventId, userId, items: [...], preferences: {...} }
   * @param {string} eventId
   */
  async fetchWishlist(eventId) {
    if (!eventId) {
      throw createApiError('An eventId is required to fetch a wishlist.', 'VALIDATION_ERROR', 400);
    }
    return apiRequest('getWishlist', {
      method: 'GET',
      pathParams: { eventId }
    });
  },

  /** Backward-compatible alias for fetchWishlist. */
  async getWishlist(eventId) {
    return this.fetchWishlist(eventId);
  },

  /**
   * 6a-read. Get Saved Assignment Restrictions (API Gateway -> Lambda -> DynamoDB)
   * Organizer-only operation retrieving the event's configured restrictions.
   * @param {string} eventId
   */
  async getRestrictions(eventId) {
    if (!eventId || !String(eventId).trim()) {
      throw createApiError(
        'An eventId is required to load assignment restrictions.',
        'VALIDATION_ERROR',
        400
      );
    }
    return apiRequest('getRestrictions', {
      method: 'GET',
      pathParams: { eventId: String(eventId).trim() }
    });
  },

  /**
   * 6a. Save Assignment Restrictions (API Gateway -> Lambda -> DynamoDB)
   * Organizer-only operation replacing the event's restriction rules.
   * @param {string} eventId
   * @param {Array<{ giverId: string, excludedRecipientId: string, mutual?: boolean }>} restrictions
   */
  async saveRestrictions(eventId, restrictions) {
    if (!eventId || !String(eventId).trim()) {
      throw createApiError(
        'An eventId is required to save assignment restrictions.',
        'VALIDATION_ERROR',
        400
      );
    }
    if (!Array.isArray(restrictions)) {
      throw createApiError('Restrictions must be an array.', 'VALIDATION_ERROR', 400);
    }
    return apiRequest('saveRestrictions', {
      method: 'POST',
      body: {
        eventId: String(eventId).trim(),
        restrictions
      }
    });
  },

  /**
   * 6b. Generate Secret Santa Draw Assignments (API Gateway -> Lambda -> DynamoDB)
   * Organizer-only operation requiring >= 3 active participants. Returns status summary without exposing pairings.
   * @param {string} eventId
   */
  async generateAssignments(eventId) {
    if (!eventId) {
      throw createApiError('An eventId is required to start the Secret Santa draw.', 'VALIDATION_ERROR', 400);
    }
    return apiRequest('generateAssignments', {
      method: 'POST',
      body: { eventId }
    });
  },

  /**
   * 6c. Drop / Remove Event Participant (API Gateway -> Lambda -> DynamoDB)
   * Organizer-only removal operation supporting optional post-draw assignment regeneration.
   * @param {string} eventId
   * @param {string} participantId
   * @param {{ reason?: string, regenerate?: boolean }} [options={}]
   */
  async dropoutParticipant(eventId, participantId, options = {}) {
    if (!eventId || !String(eventId).trim()) {
      throw createApiError('An eventId is required to remove a participant.', 'VALIDATION_ERROR', 400);
    }
    if (!participantId || !String(participantId).trim()) {
      throw createApiError('A participantId is required to remove a participant.', 'VALIDATION_ERROR', 400);
    }
    const opts = options && typeof options === 'object' ? options : {};
    return apiRequest('dropoutParticipant', {
      method: 'POST',
      body: {
        eventId: String(eventId).trim(),
        participantId: String(participantId).trim(),
        reason: typeof opts.reason === 'string' ? opts.reason.trim() : '',
        regenerate: opts.regenerate === undefined ? true : Boolean(opts.regenerate)
      }
    });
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
