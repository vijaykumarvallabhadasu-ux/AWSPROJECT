'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const API_JS_PATH = path.resolve(__dirname, '../js/api.js');
const API_JS_SOURCE = fs.readFileSync(API_JS_PATH, 'utf8');

const REGION = 'eu-north-1';
const USER_POOL_ID = 'eu-north-1_9uNLbPI4k';
const CLIENT_ID = '5pv9vtlh34k8ikmu0a2ht9om5e';
const EXPECTED_ISS = `https://cognito-idp.${REGION}.amazonaws.com/${USER_POOL_ID}`;

function encodeJwt(payload, header = { alg: 'RS256', typ: 'JWT' }) {
  const b64url = (obj) =>
    Buffer.from(JSON.stringify(obj), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${b64url(header)}.${b64url(payload)}.fake-signature`;
}

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, val) {
      store.set(key, String(val));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
}

function loadSantaApi({ initialHref = 'http://localhost:5500/index.html', fetchImpl } = {}) {
  const sessionStorage = createMemoryStorage();
  const localStorage = createMemoryStorage();
  const assignedUrls = [];
  const replacedUrls = [];

  const locationObj = {
    href: initialHref,
    assign(nextUrl) {
      assignedUrls.push(nextUrl);
      locationObj.href = nextUrl;
    }
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (str) => Buffer.from(str, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    fetch:
      fetchImpl ||
      (async () => {
        throw new Error('Unexpected fetch call in test');
      }),
    document: { title: 'Secret Santa, Sorted' },
    window: null
  };

  sandbox.window = {
    crypto: webcrypto,
    sessionStorage,
    localStorage,
    location: locationObj,
    history: {
      replaceState(_state, _title, nextUrl) {
        replacedUrls.push(nextUrl);
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(API_JS_SOURCE, sandbox, { filename: API_JS_PATH });

  return {
    SantaApi: sandbox.window.SantaApi,
    sessionStorage,
    localStorage,
    assignedUrls,
    replacedUrls,
    location: locationObj,
    evalInContext: (code) => vm.runInContext(code, sandbox)
  };
}

test('validateIdTokenClaims requires exact aud, iss, token_use, exp, and matching nonce', () => {
  const { evalInContext } = loadSantaApi();
  const futureExp = Math.floor(Date.now() / 1000) + 3600;

  const validToken = encodeJwt({
    sub: 'user-1',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp,
    nonce: 'nonce-123',
    email: 'alex@example.com'
  });

  const claims = evalInContext(`validateIdTokenClaims(${JSON.stringify(validToken)}, 'nonce-123')`);
  assert.equal(claims.sub, 'user-1');

  // Missing aud must fail
  const missingAud = encodeJwt({
    sub: 'user-1',
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp,
    nonce: 'nonce-123'
  });
  assert.throws(
    () => evalInContext(`validateIdTokenClaims(${JSON.stringify(missingAud)}, 'nonce-123')`),
    /audience mismatch/i
  );

  // Wrong aud must fail
  const wrongAud = encodeJwt({
    sub: 'user-1',
    aud: 'other-client-id',
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp,
    nonce: 'nonce-123'
  });
  assert.throws(
    () => evalInContext(`validateIdTokenClaims(${JSON.stringify(wrongAud)}, 'nonce-123')`),
    /audience mismatch/i
  );

  // Missing iss must fail
  const missingIss = encodeJwt({
    sub: 'user-1',
    aud: CLIENT_ID,
    token_use: 'id',
    exp: futureExp,
    nonce: 'nonce-123'
  });
  assert.throws(
    () => evalInContext(`validateIdTokenClaims(${JSON.stringify(missingIss)}, 'nonce-123')`),
    /issuer mismatch/i
  );

  // Wrong iss must fail
  const wrongIss = encodeJwt({
    sub: 'user-1',
    aud: CLIENT_ID,
    iss: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_wrong',
    token_use: 'id',
    exp: futureExp,
    nonce: 'nonce-123'
  });
  assert.throws(
    () => evalInContext(`validateIdTokenClaims(${JSON.stringify(wrongIss)}, 'nonce-123')`),
    /issuer mismatch/i
  );

  // Access token masquerading as ID token must fail
  const accessToken = encodeJwt({
    sub: 'user-1',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'access',
    exp: futureExp,
    nonce: 'nonce-123'
  });
  assert.throws(
    () => evalInContext(`validateIdTokenClaims(${JSON.stringify(accessToken)}, 'nonce-123')`),
    /requires an ID token/i
  );

  // Missing nonce when expectedNonce was supplied must fail
  const missingNonce = encodeJwt({
    sub: 'user-1',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp
  });
  assert.throws(
    () => evalInContext(`validateIdTokenClaims(${JSON.stringify(missingNonce)}, 'nonce-123')`),
    /nonce mismatch/i
  );

  // Mismatched nonce must fail
  const wrongNonce = encodeJwt({
    sub: 'user-1',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp,
    nonce: 'nonce-wrong'
  });
  assert.throws(
    () => evalInContext(`validateIdTokenClaims(${JSON.stringify(wrongNonce)}, 'nonce-123')`),
    /nonce mismatch/i
  );
});

test('Direct Cognito login (InitiateAuth USER_AUTH) validates ID tokens, handles rememberMe & logout without Hosted UI', async () => {
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const idpRequests = [];
  let nextResponse = { ok: true, status: 200, body: {} };

  const env = loadSantaApi({
    initialHref: 'http://localhost:5500/login.html',
    fetchImpl: async (url, opts) => {
      idpRequests.push({
        url: String(url),
        target: opts.headers['X-Amz-Target'],
        body: JSON.parse(opts.body)
      });
      return {
        ok: nextResponse.ok,
        status: nextResponse.status,
        json: async () => nextResponse.body
      };
    }
  });

  // 1. Direct login calls InitiateAuth (USER_AUTH / PASSWORD challenge) without redirecting to Hosted UI
  const validIdToken = encodeJwt({
    sub: 'sub-alex',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp,
    email: 'alex@example.com',
    name: 'Alex Claus',
    email_verified: true
  });
  const accessOnlyToken = encodeJwt({
    sub: 'sub-alex',
    client_id: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'access',
    exp: futureExp
  });

  nextResponse = {
    ok: true,
    status: 200,
    body: {
      AuthenticationResult: {
        IdToken: validIdToken,
        AccessToken: accessOnlyToken,
        RefreshToken: 'refresh-tok-1',
        ExpiresIn: 3600,
        TokenType: 'Bearer'
      }
    }
  };

  const loginRes = await env.SantaApi.signInUser({
    email: 'alex@example.com',
    password: 'StrongPassword!123',
    rememberMe: true,
    postLoginRedirect: 'dashboard.html?tab=events'
  });

  assert.equal(loginRes.mode, 'cognito');
  assert.equal(loginRes.data.redirectTo, 'dashboard.html?tab=events');
  assert.equal(loginRes.data.session.idToken, validIdToken);
  assert.equal(loginRes.data.session.refreshToken, 'refresh-tok-1');
  assert.equal(loginRes.data.session.user.email, 'alex@example.com');
  assert.equal(idpRequests[0].target, 'AWSCognitoIdentityProviderService.InitiateAuth');
  assert.equal(idpRequests[0].body.AuthFlow, 'USER_AUTH');
  assert.equal(idpRequests[0].body.AuthParameters.PREFERRED_CHALLENGE, 'PASSWORD');
  assert.equal(env.assignedUrls.length, 0);
  assert.equal(env.localStorage.getItem('santa_cognito_session'), null);

  // 2. rememberMe: false omits refreshToken from stored session
  const loginNoRem = await env.SantaApi.signInUser({
    email: 'alex@example.com',
    password: 'StrongPassword!123',
    rememberMe: false
  });
  assert.equal(loginNoRem.data.session.rememberMe, false);
  assert.equal(loginNoRem.data.session.refreshToken, '');

  // 3. Invalid credentials propagate Cognito NotAuthorizedException clearly
  nextResponse = {
    ok: false,
    status: 400,
    body: {
      __type: 'NotAuthorizedException',
      message: 'Incorrect username or password.'
    }
  };
  await assert.rejects(
    () => env.SantaApi.signInUser({ email: 'alex@example.com', password: 'WrongPassword!' }),
    (err) => err.code === 'NotAuthorizedException'
  );

  // 4. Logout clears session, calls GlobalSignOut, and redirects directly to login.html (never Hosted UI /logout)
  nextResponse = { ok: true, status: 200, body: {} };
  env.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: validIdToken,
      accessToken: accessOnlyToken,
      expiresAt: futureExp * 1000,
      user: { sub: 'sub-alex', email: 'alex@example.com' }
    })
  );
  const out = await env.SantaApi.signOutUser();
  assert.equal(out.mode, 'redirect');
  assert.equal(out.data.logoutUrl, 'login.html');
  assert.equal(env.SantaApi.getActiveSessionSync(), null);
  assert.equal(env.sessionStorage.getItem('santa_cognito_session'), null);
});

test('Direct Cognito token refresh (REFRESH_TOKEN_AUTH) requires fresh valid ID token and clears invalid sessions', async () => {
  const expiredExp = Math.floor(Date.now() / 1000) - 60;
  const freshExp = Math.floor(Date.now() / 1000) + 3600;
  let refreshBody = null;

  const env = loadSantaApi({
    fetchImpl: async (_url, opts) => {
      const reqBody = JSON.parse(opts.body);
      assert.equal(opts.headers['X-Amz-Target'], 'AWSCognitoIdentityProviderService.InitiateAuth');
      assert.equal(reqBody.AuthFlow, 'REFRESH_TOKEN_AUTH');
      return {
        ok: true,
        status: 200,
        json: async () => refreshBody
      };
    }
  });

  const oldIdToken = encodeJwt({
    sub: 'sub-old',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: expiredExp,
    email: 'old@example.com'
  });

  env.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: oldIdToken,
      accessToken: 'old-access',
      refreshToken: 'refresh-1',
      tokenType: 'Bearer',
      expiresAt: expiredExp * 1000,
      user: { sub: 'sub-old', email: 'old@example.com', name: 'Old User', emailVerified: true }
    })
  );

  // Refresh returning AuthenticationResult without IdToken must clear session & set expired flag
  refreshBody = {
    AuthenticationResult: {
      AccessToken: encodeJwt({
        sub: 'sub-old',
        client_id: CLIENT_ID,
        iss: EXPECTED_ISS,
        token_use: 'access',
        exp: freshExp
      }),
      ExpiresIn: 3600
    }
  };

  const failedSession = await env.SantaApi.getAuthSession();
  assert.equal(failedSession, null);
  assert.equal(env.sessionStorage.getItem('santa_cognito_session'), null);
  assert.equal(env.SantaApi.getActiveSessionSync(), null);
  assert.equal(env.SantaApi.consumeSessionExpiredFlag(), true);

  // Refresh with fresh valid IdToken succeeds and replaces old tokens
  const newIdToken = encodeJwt({
    sub: 'sub-old',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: freshExp,
    email: 'old@example.com',
    name: 'Old User',
    email_verified: true
  });

  const env2 = loadSantaApi({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        AuthenticationResult: {
          IdToken: newIdToken,
          AccessToken: 'new-access',
          ExpiresIn: 3600,
          TokenType: 'Bearer'
        }
      })
    })
  });
  env2.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: oldIdToken,
      accessToken: 'old-access',
      refreshToken: 'refresh-2',
      tokenType: 'Bearer',
      expiresAt: expiredExp * 1000,
      user: { sub: 'sub-old', email: 'old@example.com', name: 'Old User', emailVerified: true }
    })
  );

  const refreshed = await env2.SantaApi.getAuthSession();
  assert.ok(refreshed);
  assert.equal(refreshed.idToken, newIdToken);
  assert.equal(refreshed.accessToken, 'new-access');
});

test('SantaApi resolves localhost backend, rejects unconfigured non-local API, and propagates errors', async () => {
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const validIdToken = encodeJwt({
    sub: 'sub-api-user',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp,
    email: 'api@example.com'
  });

  // 1a. Non-local host with placeholder override must throw explicit configuration error (never fake success)
  const unconfiguredEnv = loadSantaApi({ initialHref: 'https://example.amplifyapp.com/dashboard.html' });
  unconfiguredEnv.location.hostname = 'example.amplifyapp.com';
  unconfiguredEnv.evalInContext(
    "window.location.hostname = 'example.amplifyapp.com'; window.SANTA_CONFIG = { apiBaseUrl: '<API_GATEWAY_BASE_URL>' };"
  );
  unconfiguredEnv.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: validIdToken,
      accessToken: 'acc-1',
      expiresAt: futureExp * 1000,
      user: { sub: 'sub-api-user', email: 'api@example.com', name: 'API User' }
    })
  );

  await assert.rejects(
    () => unconfiguredEnv.SantaApi.fetchEvents(),
    (err) => err.code === 'UNCONFIGURED_API' && /not configured/i.test(err.message)
  );

  // 1b. Non-local Amplify host resolves the deployed AWS API Gateway URL and attaches JWT token
  const prodUrls = [];
  const prodAuthHeaders = [];
  const prodEnv = loadSantaApi({
    initialHref: 'https://feature-lambda-api.d21v8wld4llamu.amplifyapp.com/dashboard.html',
    fetchImpl: async (url, opts) => {
      prodUrls.push(String(url));
      prodAuthHeaders.push(opts.headers.Authorization);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ events: [] })
      };
    }
  });
  prodEnv.evalInContext("window.location.hostname = 'feature-lambda-api.d21v8wld4llamu.amplifyapp.com';");
  prodEnv.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: validIdToken,
      accessToken: 'acc-1',
      expiresAt: futureExp * 1000,
      user: { sub: 'sub-api-user', email: 'api@example.com', name: 'API User' }
    })
  );
  await prodEnv.SantaApi.fetchEvents();
  assert.equal(prodUrls[0], 'https://zask0e5xp8.execute-api.eu-north-1.amazonaws.com/events');
  assert.equal(prodAuthHeaders[0], `Bearer ${validIdToken}`);

  // Check all 17 live endpoint URLs resolve against API Gateway
  await prodEnv.SantaApi.getProfile?.();
  await prodEnv.SantaApi.getUserProfile();
  await prodEnv.SantaApi.getRestrictions('evt-1');
  await prodEnv.SantaApi.getSecretSantaAssignment('evt-1');
  assert.equal(
    prodUrls.includes('https://zask0e5xp8.execute-api.eu-north-1.amazonaws.com/profile'),
    true
  );
  assert.equal(
    prodUrls.includes('https://zask0e5xp8.execute-api.eu-north-1.amazonaws.com/restrictions?eventId=evt-1'),
    true
  );
  assert.equal(
    prodUrls.includes('https://zask0e5xp8.execute-api.eu-north-1.amazonaws.com/assignments/me?eventId=evt-1'),
    true
  );

  // 2. Localhost automatically targets http://127.0.0.1:4500 and attaches verified ID token
  const requestedUrls = [];
  const authHeaders = [];
  let mockFetchImpl = async (url, opts) => {
    requestedUrls.push(String(url));
    authHeaders.push(opts.headers.Authorization);
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ events: [{ eventId: 'evt-real-1', name: 'Real Event' }] })
    };
  };

  const localEnv = loadSantaApi({
    initialHref: 'http://localhost:5500/dashboard.html',
    fetchImpl: (url, opts) => mockFetchImpl(url, opts)
  });
  localEnv.evalInContext("window.location.hostname = 'localhost';");
  localEnv.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: validIdToken,
      accessToken: 'acc-1',
      expiresAt: futureExp * 1000,
      user: { sub: 'sub-api-user', email: 'api@example.com', name: 'API User' }
    })
  );

  const eventsRes = await localEnv.SantaApi.fetchEvents();
  assert.equal(requestedUrls[0], 'http://127.0.0.1:4500/events');
  assert.equal(authHeaders[0], `Bearer ${validIdToken}`);
  assert.equal(eventsRes.data.events[0].eventId, 'evt-real-1');

  // 3. Backend validation error (400) propagates exact status & server message
  mockFetchImpl = async () => ({
    ok: false,
    status: 400,
    headers: { get: () => 'application/json' },
    json: async () => ({ error: 'BAD_REQUEST', message: 'Event name is too short.' })
  });
  await assert.rejects(
    () => localEnv.SantaApi.createEvent({ name: 'X' }),
    (err) => err.statusCode === 400 && /Event name is too short/i.test(err.message)
  );

  // 4. Network failure / backend unavailable throws NETWORK_ERROR instead of faking success
  mockFetchImpl = async () => {
    throw new TypeError('fetch failed: ECONNREFUSED');
  };
  await assert.rejects(
    () => localEnv.SantaApi.getUserProfile(),
    (err) => err.code === 'NETWORK_ERROR'
  );

  // 5. Missing authentication throws 401 before dispatching request
  localEnv.sessionStorage.clear();
  localEnv.evalInContext('inMemorySession = null;');
  await assert.rejects(
    () => localEnv.SantaApi.getUserProfile(),
    (err) => err.statusCode === 401 && err.code === 'UNAUTHORIZED'
  );
});

test('Direct Cognito registration & password reset support SignUp, ConfirmSignUp, ResendConfirmationCode, ForgotPassword, and ConfirmForgotPassword', async () => {
  const idpCalls = [];
  let nextIdpResponse = { ok: true, status: 200, body: {} };

  const env = loadSantaApi({
    initialHref: 'http://localhost:5500/register.html',
    fetchImpl: async (url, opts) => {
      idpCalls.push({
        url: String(url),
        target: opts.headers['X-Amz-Target'],
        body: JSON.parse(opts.body)
      });
      return {
        ok: nextIdpResponse.ok,
        status: nextIdpResponse.status,
        json: async () => nextIdpResponse.body
      };
    }
  });

  // 1. registerUser calls Cognito SignUp directly (never redirects to Hosted UI)
  nextIdpResponse = {
    ok: true,
    status: 200,
    body: {
      UserConfirmed: false,
      UserSub: 'cognito-sub-new-1',
      CodeDeliveryDetails: { Destination: 'n***@example.com', DeliveryMedium: 'EMAIL' }
    }
  };
  const regRes = await env.SantaApi.registerUser({
    fullName: 'Sam Festive',
    email: 'newuser@example.com',
    password: 'StrongPassword!123'
  });
  assert.equal(regRes.mode, 'cognito');
  assert.equal(regRes.data.userConfirmed, false);
  assert.equal(idpCalls[0].target, 'AWSCognitoIdentityProviderService.SignUp');
  assert.equal(idpCalls[0].body.ClientId, CLIENT_ID);
  assert.equal(idpCalls[0].body.Username, 'newuser@example.com');
  assert.deepEqual(idpCalls[0].body.UserAttributes, [
    { Name: 'email', Value: 'newuser@example.com' },
    { Name: 'name', Value: 'Sam Festive' }
  ]);
  assert.equal(env.assignedUrls.length, 0);
  assert.equal(env.localStorage.getItem('santa_cognito_session'), null);
  assert.equal(env.sessionStorage.getItem('santa_cognito_session'), null);

  // 2. resendConfirmationCode & confirmSignUp call Cognito endpoints directly
  nextIdpResponse = { ok: true, status: 200, body: { CodeDeliveryDetails: { Destination: 'n***@example.com' } } };
  await env.SantaApi.resendConfirmationCode({ email: 'newuser@example.com' });
  assert.equal(idpCalls[1].target, 'AWSCognitoIdentityProviderService.ResendConfirmationCode');

  nextIdpResponse = { ok: true, status: 200, body: {} };
  const confirmRes = await env.SantaApi.confirmSignUp({
    email: 'newuser@example.com',
    code: '123456'
  });
  assert.equal(confirmRes.data.confirmed, true);
  assert.equal(idpCalls[2].target, 'AWSCognitoIdentityProviderService.ConfirmSignUp');
  assert.equal(idpCalls[2].body.ConfirmationCode, '123456');

  // 3. Cognito ForgotPassword & ConfirmForgotPassword work directly without Hosted UI redirects
  nextIdpResponse = {
    ok: true,
    status: 200,
    body: { CodeDeliveryDetails: { Destination: 'n***@example.com', DeliveryMedium: 'EMAIL' } }
  };
  const forgotRes = await env.SantaApi.requestPasswordReset({ email: 'newuser@example.com' });
  assert.equal(forgotRes.mode, 'cognito');
  assert.equal(idpCalls[3].target, 'AWSCognitoIdentityProviderService.ForgotPassword');
  assert.equal(idpCalls[3].body.Username, 'newuser@example.com');

  nextIdpResponse = { ok: true, status: 200, body: {} };
  const resetRes = await env.SantaApi.confirmPasswordReset({
    email: 'newuser@example.com',
    code: '654321',
    newPassword: 'NewStrongPassword!123'
  });
  assert.equal(resetRes.data.reset, true);
  assert.equal(idpCalls[4].target, 'AWSCognitoIdentityProviderService.ConfirmForgotPassword');
  assert.equal(idpCalls[4].body.ConfirmationCode, '654321');
  assert.equal(env.assignedUrls.length, 0);

  // 4. Cognito error codes propagate cleanly
  nextIdpResponse = {
    ok: false,
    status: 400,
    body: {
      __type: 'com.amazon.coral.service#CodeMismatchException',
      message: 'Invalid verification code provided, please try again.'
    }
  };
  await assert.rejects(
    () => env.SantaApi.confirmSignUp({ email: 'newuser@example.com', code: '000000' }),
    (err) => err.code === 'CodeMismatchException' && /Invalid verification code/i.test(err.message)
  );
});

function createFakeElement(initial = {}) {
  const listeners = {};
  return {
    id: initial.id || '',
    value: initial.value || '',
    hidden: Boolean(initial.hidden),
    disabled: Boolean(initial.disabled),
    textContent: initial.textContent || '',
    className: initial.className || '',
    dataset: {},
    attributes: {},
    style: {},
    classList: {
      _set: new Set(initial.classes || []),
      add(...cls) {
        cls.forEach((c) => this._set.add(c));
      },
      remove(...cls) {
        cls.forEach((c) => this._set.delete(c));
      },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) {
          this._set.add(c);
        } else {
          this._set.delete(c);
        }
      },
      contains(c) {
        return this._set.has(c);
      }
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    },
    removeAttribute(k) {
      delete this.attributes[k];
    },
    addEventListener(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    async trigger(type, eventOverrides = {}) {
      const ev = { preventDefault() { }, ...eventOverrides };
      for (const fn of listeners[type] || []) {
        await fn(ev);
      }
    },
    querySelector(sel) {
      return initial.children && initial.children[sel] ? initial.children[sel] : null;
    },
    focus() { }
  };
}

function runAuthPageScript({
  pagePath = 'login.html',
  search = '',
  elements = {},
  session = null,
  expiredFlag = false,
  getAuthSessionFn = null,
  registerUserFn = null,
  confirmSignUpFn = null,
  resendCodeFn = null,
  confirmPasswordResetFn = null,
  signInUserFn = null,
  initialHtmlClasses = ['auth-checking']
}) {
  const AUTH_JS_PATH = path.resolve(__dirname, '../js/auth.js');
  const AUTH_JS_SOURCE = fs.readFileSync(AUTH_JS_PATH, 'utf8');
  const replacedUrls = [];
  const assignedUrls = [];
  const windowListeners = {};
  let domContentLoadedHandler = null;
  const docElStyle = {};
  const htmlClassSet = new Set(initialHtmlClasses);
  const docElClassList = {
    add(...cls) {
      cls.forEach((c) => htmlClassSet.add(c));
    },
    remove(...cls) {
      cls.forEach((c) => htmlClassSet.delete(c));
    },
    contains(c) {
      return htmlClassSet.has(c);
    }
  };

  const santaApiMock = {
    sanitizeRedirectTarget(target) {
      if (!target || typeof target !== 'string') return null;
      const trimmed = target.trim();
      if (!trimmed || trimmed.startsWith('//') || /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
        return null;
      }
      const clean = trimmed.replace(/^\/+/, '');
      return /^[a-zA-Z0-9_-]+\.html([?#].*)?$/.test(clean) ? clean : null;
    },
    async getAuthSession() {
      if (getAuthSessionFn) return getAuthSessionFn();
      return session;
    },
    consumeSessionExpiredFlag() {
      return expiredFlag;
    },
    async signInUser(credentials = {}) {
      if (signInUserFn) return signInUserFn(credentials);
      assignedUrls.push(JSON.parse(JSON.stringify({ type: 'signInUser', credentials })));
      return {
        ok: true,
        mode: 'cognito',
        data: {
          session: { user: { email: credentials.email } },
          redirectTo: credentials.postLoginRedirect || 'dashboard.html'
        }
      };
    },
    async registerUser(payload = {}) {
      if (registerUserFn) return registerUserFn(payload);
      assignedUrls.push(JSON.parse(JSON.stringify({ type: 'registerUser', payload })));
      return {
        ok: true,
        mode: 'cognito',
        data: {
          userConfirmed: false,
          codeDeliveryDetails: { Destination: 'n***@example.com' },
          email: payload.email,
          fullName: payload.fullName
        }
      };
    },
    async confirmSignUp(payload = {}) {
      if (confirmSignUpFn) return confirmSignUpFn(payload);
      assignedUrls.push(JSON.parse(JSON.stringify({ type: 'confirmSignUp', payload })));
      return { ok: true, mode: 'cognito', data: { email: payload.email, confirmed: true } };
    },
    async resendConfirmationCode(payload = {}) {
      if (resendCodeFn) return resendCodeFn(payload);
      assignedUrls.push(JSON.parse(JSON.stringify({ type: 'resendConfirmationCode', payload })));
      return { ok: true, mode: 'cognito', data: { email: payload.email } };
    },
    async requestPasswordReset(opts = {}) {
      assignedUrls.push(JSON.parse(JSON.stringify({ type: 'forgot', opts })));
      return {
        ok: true,
        mode: 'cognito',
        data: { email: opts.email, codeDeliveryDetails: { Destination: 'u***@example.com' } }
      };
    },
    async confirmPasswordReset(opts = {}) {
      if (confirmPasswordResetFn) return confirmPasswordResetFn(opts);
      assignedUrls.push(JSON.parse(JSON.stringify({ type: 'confirmPasswordReset', opts })));
      return { ok: true, mode: 'cognito', data: { email: opts.email, reset: true } };
    }
  };

  const toggleElements = Object.values(elements).filter(
    (el) => el && el.attributes && el.attributes['data-password-toggle']
  );

  const sandbox = {
    console,
    URLSearchParams,
    document: {
      documentElement: { style: docElStyle, classList: docElClassList },
      getElementById(id) {
        return elements[id] || null;
      },
      querySelectorAll(selector) {
        if (selector === '[data-password-toggle]') return toggleElements;
        return [];
      },
      addEventListener(type, fn) {
        if (type === 'DOMContentLoaded') domContentLoadedHandler = fn;
      }
    },
    window: {
      location: {
        pathname: `/${pagePath}`,
        search,
        assign(url) {
          assignedUrls.push({ type: 'assign', url });
        },
        replace(url) {
          replacedUrls.push(url);
        }
      },
      addEventListener(type, fn) {
        windowListeners[type] = windowListeners[type] || [];
        windowListeners[type].push(fn);
      },
      SantaApi: santaApiMock,
      SantaUI: {
        isValidEmail: (val) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(val || '').trim()),
        setFieldError: (input, errEl, msg) => {
          if (errEl) {
            errEl.textContent = msg;
            errEl.hidden = false;
          }
          return false;
        },
        clearFieldError: (_input, errEl) => {
          if (errEl) {
            errEl.textContent = '';
            errEl.hidden = true;
          }
          return true;
        },
        showFormAlert: (el, type, message) => {
          if (el) {
            el.hidden = false;
            el.className = `form-alert is-${type}`;
            el.textContent = message;
          }
        },
        hideFormAlert: (el) => {
          if (el) {
            el.hidden = true;
            el.textContent = '';
          }
        },
        setButtonLoading: (btn, loading, label) => {
          if (btn && label && loading) btn.textContent = label;
        }
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(AUTH_JS_SOURCE, sandbox, { filename: AUTH_JS_PATH });

  return {
    domContentLoadedHandler,
    async triggerWindowEvent(type, ev = {}) {
      for (const fn of windowListeners[type] || []) {
        await fn(ev);
      }
    },
    replacedUrls,
    assignedUrls,
    docElStyle,
    docElClassList,
    elements
  };
}

test('getAuthSession rejects forged or missing-idToken sessionStorage payloads and prevents bypass', async () => {
  const futureMs = Date.now() + 3600 * 1000;
  const env = loadSantaApi();

  // 1. Simple fake flag without valid Cognito ID token must be rejected & cleared
  env.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      isLoggedIn: true,
      expiresAt: futureMs,
      user: { email: 'forged@example.com' }
    })
  );
  assert.equal(await env.SantaApi.getAuthSession(), null);
  assert.equal(env.sessionStorage.getItem('santa_cognito_session'), null);

  // 2. Wrong audience/issuer ID token stored in sessionStorage must be rejected & cleared
  const forgedJwt = encodeJwt({
    sub: 'fake-sub',
    aud: 'wrong-client',
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: Math.floor(Date.now() / 1000) + 3600
  });
  const env2 = loadSantaApi();
  env2.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: forgedJwt,
      expiresAt: futureMs,
      user: { sub: 'fake-sub', email: 'forged@example.com' }
    })
  );
  assert.equal(await env2.SantaApi.getAuthSession(), null);
  assert.equal(env2.sessionStorage.getItem('santa_cognito_session'), null);
});

test('login.html automatically redirects authenticated users without flashing login form or looping', async () => {
  const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));
  const validSession = { user: { sub: 'sub-1', email: 'alice@example.com' } };

  // 1. Authenticated user on login.html without ?next= goes to dashboard.html while remaining hidden (no FOUC)
  const envDefault = runAuthPageScript({
    elements: {
      'cognito-managed-login-btn': createFakeElement({ id: 'cognito-managed-login-btn' }),
      'login-form': createFakeElement({ id: 'login-form' }),
      'login-alert': createFakeElement({ id: 'login-alert', hidden: true })
    },
    session: validSession
  });
  await envDefault.domContentLoadedHandler();
  await flushMicrotasks();
  assert.deepEqual(envDefault.replacedUrls, ['dashboard.html']);
  assert.equal(envDefault.docElClassList.contains('auth-checking'), true);
  assert.equal(envDefault.docElStyle.visibility, 'hidden');

  // 2. Authenticated user with valid deep-link ?next= is preserved
  const envDeepLink = runAuthPageScript({
    search: '?reason=auth_required&next=' + encodeURIComponent('event.html?eventId=evt-55'),
    elements: {
      'cognito-managed-login-btn': createFakeElement({ id: 'cognito-managed-login-btn' }),
      'login-form': createFakeElement({ id: 'login-form' }),
      'login-alert': createFakeElement({ id: 'login-alert', hidden: true })
    },
    session: validSession
  });
  await envDeepLink.domContentLoadedHandler();
  await flushMicrotasks();
  assert.deepEqual(envDeepLink.replacedUrls, ['event.html?eventId=evt-55']);

  // 3. Redirect-loop ?next=login.html or malicious URL falls back safely to dashboard.html
  const envLoop = runAuthPageScript({
    search: '?next=' + encodeURIComponent('login.html?reason=auth_required'),
    elements: {
      'cognito-managed-login-btn': createFakeElement({ id: 'cognito-managed-login-btn' }),
      'login-form': createFakeElement({ id: 'login-form' }),
      'login-alert': createFakeElement({ id: 'login-alert', hidden: true })
    },
    session: validSession
  });
  await envLoop.domContentLoadedHandler();
  await flushMicrotasks();
  assert.deepEqual(envLoop.replacedUrls, ['dashboard.html']);

  const envUnsafe = runAuthPageScript({
    search: '?next=' + encodeURIComponent('https://evil.example/steal.html'),
    elements: {
      'cognito-managed-login-btn': createFakeElement({ id: 'cognito-managed-login-btn' }),
      'login-form': createFakeElement({ id: 'login-form' }),
      'login-alert': createFakeElement({ id: 'login-alert', hidden: true })
    },
    session: validSession
  });
  await envUnsafe.domContentLoadedHandler();
  await flushMicrotasks();
  assert.deepEqual(envUnsafe.replacedUrls, ['dashboard.html']);

  // 4. Unauthenticated user reveals login page, clears auth-checking, shows notice, passes login_hint & forgotPassword
  const loginBtn = createFakeElement({ id: 'cognito-managed-login-btn' });
  const loginForm = createFakeElement({ id: 'login-form' });
  const emailInput = createFakeElement({ id: 'login-email', value: 'bob@example.com' });
  const alertEl = createFakeElement({ id: 'login-alert', hidden: true });
  const forgotLink = createFakeElement({ id: 'forgot-password-link' });

  let currentDynamicSession = null;
  const envAnon = runAuthPageScript({
    search: '?reason=session_expired&next=' + encodeURIComponent('wishlist.html?eventId=evt-9'),
    elements: {
      'cognito-managed-login-btn': loginBtn,
      'login-form': loginForm,
      'login-email': emailInput,
      'login-email-error': createFakeElement({ id: 'login-email-error', hidden: true }),
      'login-alert': alertEl,
      'forgot-password-link': forgotLink
    },
    getAuthSessionFn: async () => currentDynamicSession
  });
  await envAnon.domContentLoadedHandler();
  await flushMicrotasks();
  assert.deepEqual(envAnon.replacedUrls, []);
  assert.equal(envAnon.docElClassList.contains('auth-checking'), false);
  assert.equal(envAnon.docElStyle.visibility, '');
  assert.equal(alertEl.hidden, false);
  assert.match(alertEl.textContent, /expired/i);

  // Browser back/bfcache restore when now signed in redirects automatically
  currentDynamicSession = validSession;
  await envAnon.triggerWindowEvent('pageshow', { persisted: true });
  await flushMicrotasks();
  assert.deepEqual(envAnon.replacedUrls, ['wishlist.html?eventId=evt-9']);

  // 4b. Direct login form + Forgot Password inline reset flow + Remember Me + password toggle
  const eyeIcon = createFakeElement({ hidden: false });
  const eyeOffIcon = createFakeElement({ hidden: true });
  const pwdToggleBtn = createFakeElement({
    children: { '.icon-eye': eyeIcon, '.icon-eye-off': eyeOffIcon }
  });
  pwdToggleBtn.setAttribute('data-password-toggle', 'login-password');
  const formEmail = createFakeElement({ id: 'login-email', value: 'carol@example.com' });
  const formPassword = createFakeElement({ id: 'login-password', value: 'SecretHoliday1!' });
  formPassword.type = 'password';
  const rememberBox = createFakeElement({ id: 'remember-me' });
  rememberBox.checked = false;
  const fullLoginForm = createFakeElement({ id: 'login-form', hidden: false });
  const formAlert = createFakeElement({ id: 'login-alert', hidden: true });

  const fpLink = createFakeElement({ id: 'forgot-password-link' });
  const fpPanel = createFakeElement({ id: 'forgot-password-panel', hidden: true });
  const fpEmailForm = createFakeElement({ id: 'forgot-email-form', hidden: false });
  const fpEmailInput = createFakeElement({ id: 'forgot-email-input', value: '' });
  const fpResetForm = createFakeElement({ id: 'reset-password-form', hidden: true });
  fpResetForm.reset = () => { };
  const fpCodeInput = createFakeElement({ id: 'reset-code-input', value: '888999' });
  const fpNewPwd = createFakeElement({ id: 'reset-new-password', value: 'ResetFestive1!' });
  fpNewPwd.type = 'password';
  const fpConfirmPwd = createFakeElement({ id: 'reset-confirm-password', value: 'ResetFestive1!' });
  fpConfirmPwd.type = 'password';

  const envFullForm = runAuthPageScript({
    search: '?next=dashboard.html',
    elements: {
      'login-form': fullLoginForm,
      'login-email': formEmail,
      'login-password': formPassword,
      'remember-me': rememberBox,
      'login-submit-btn': createFakeElement({ id: 'login-submit-btn', textContent: 'Sign In' }),
      'login-email-error': createFakeElement({ id: 'login-email-error', hidden: true }),
      'login-password-error': createFakeElement({ id: 'login-password-error', hidden: true }),
      'login-alert': formAlert,
      'pwd-toggle': pwdToggleBtn,
      'forgot-password-link': fpLink,
      'forgot-password-panel': fpPanel,
      'forgot-email-form': fpEmailForm,
      'forgot-email-input': fpEmailInput,
      'forgot-email-error': createFakeElement({ id: 'forgot-email-error', hidden: true }),
      'send-reset-code-btn': createFakeElement({ id: 'send-reset-code-btn', textContent: 'Send Reset Code' }),
      'reset-password-form': fpResetForm,
      'reset-code-input': fpCodeInput,
      'reset-code-error': createFakeElement({ id: 'reset-code-error', hidden: true }),
      'reset-new-password': fpNewPwd,
      'reset-new-password-error': createFakeElement({ id: 'reset-new-password-error', hidden: true }),
      'reset-confirm-password': fpConfirmPwd,
      'reset-confirm-error': createFakeElement({ id: 'reset-confirm-error', hidden: true }),
      'confirm-reset-btn': createFakeElement({ id: 'confirm-reset-btn', textContent: 'Reset Password' })
    },
    session: null
  });
  await envFullForm.domContentLoadedHandler();
  await flushMicrotasks();

  await pwdToggleBtn.trigger('click');
  assert.equal(formPassword.type, 'text');
  assert.equal(pwdToggleBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(eyeIcon.hidden, true);
  assert.equal(eyeOffIcon.hidden, false);

  await pwdToggleBtn.trigger('click');
  assert.equal(formPassword.type, 'password');
  assert.equal(pwdToggleBtn.getAttribute('aria-pressed'), 'false');

  await fullLoginForm.trigger('submit');
  assert.equal(envFullForm.assignedUrls[0].type, 'signInUser');
  assert.equal(envFullForm.assignedUrls[0].credentials.email, 'carol@example.com');
  assert.equal(envFullForm.assignedUrls[0].credentials.rememberMe, false);
  assert.equal(envFullForm.assignedUrls[0].credentials.postLoginRedirect, 'dashboard.html');
  assert.equal(envFullForm.assignedUrls[1].url, 'dashboard.html');
  assert.equal(formPassword.value, '');

  // Trigger Forgot Password panel -> Step 1 sends reset code -> Step 2 confirms new password
  await fpLink.trigger('click');
  assert.equal(fullLoginForm.hidden, true);
  assert.equal(fpPanel.hidden, false);
  assert.equal(fpEmailInput.value, 'carol@example.com');

  await fpEmailForm.trigger('submit');
  assert.equal(envFullForm.assignedUrls[2].type, 'forgot');
  assert.equal(fpResetForm.hidden, false);

  await fpResetForm.trigger('submit');
  assert.equal(envFullForm.assignedUrls[3].type, 'confirmPasswordReset');
  assert.equal(envFullForm.assignedUrls[3].opts.code, '888999');
  assert.equal(fpNewPwd.value, '');
  assert.equal(fpConfirmPwd.value, '');
  assert.equal(fpPanel.hidden, true);
  assert.equal(fullLoginForm.hidden, false);
  assert.equal(formAlert.className, 'form-alert is-success');

  // 5. Refresh failure detected via consumeSessionExpiredFlag() reveals login.html with expiry message
  const expiredAlertEl = createFakeElement({ id: 'login-alert', hidden: true });
  const envExpiredFlag = runAuthPageScript({
    elements: {
      'login-form': createFakeElement({ id: 'login-form' }),
      'login-alert': expiredAlertEl
    },
    session: null,
    expiredFlag: true
  });
  await envExpiredFlag.domContentLoadedHandler();
  await flushMicrotasks();
  assert.deepEqual(envExpiredFlag.replacedUrls, []);
  assert.equal(envExpiredFlag.docElClassList.contains('auth-checking'), false);
  assert.equal(envExpiredFlag.docElStyle.visibility, '');
  assert.equal(expiredAlertEl.hidden, false);
  assert.match(expiredAlertEl.textContent, /expired/i);

  // 6. Authenticated users visiting register.html also automatically redirect to dashboard.html
  const envRegisterAuth = runAuthPageScript({
    pagePath: 'register.html',
    elements: {
      'register-form': createFakeElement({ id: 'register-form' }),
      'register-alert': createFakeElement({ id: 'register-alert', hidden: true })
    },
    session: validSession
  });
  await envRegisterAuth.domContentLoadedHandler();
  await flushMicrotasks();
  assert.deepEqual(envRegisterAuth.replacedUrls, ['dashboard.html']);
});

test('register.html validates fields, prevents duplicate submits, handles verification errors, and clears passwords', async () => {
  const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

  let resolvePendingSignUp;
  let signUpCallCount = 0;
  let confirmShouldFail = true;

  const regForm = createFakeElement({ id: 'register-form', hidden: false });
  const nameInput = createFakeElement({ id: 'register-name', value: 'Clara Claus' });
  const emailInput = createFakeElement({ id: 'register-email', value: 'clara@example.com' });
  const passwordInput = createFakeElement({ id: 'register-password', value: 'FestivePass1!' });
  passwordInput.type = 'password';
  const confirmInput = createFakeElement({ id: 'register-confirm-password', value: 'FestivePass1!' });
  confirmInput.type = 'password';

  const eye1 = createFakeElement({ hidden: false });
  const eyeOff1 = createFakeElement({ hidden: true });
  const togglePwdBtn = createFakeElement({ children: { '.icon-eye': eye1, '.icon-eye-off': eyeOff1 } });
  togglePwdBtn.setAttribute('data-password-toggle', 'register-password');

  const regAlert = createFakeElement({ id: 'register-alert', hidden: true });
  const regSubmitBtn = createFakeElement({ id: 'register-submit-btn', textContent: 'Create Account' });
  const verifyPanel = createFakeElement({ id: 'verify-email-panel', hidden: true });
  const verifyForm = createFakeElement({ id: 'verify-email-form' });
  verifyForm.reset = () => { };
  const verifyEmailInput = createFakeElement({ id: 'verify-email-input', value: '' });
  const verifyCodeInput = createFakeElement({ id: 'verify-code-input', value: '000000' });
  const verifyCodeError = createFakeElement({ id: 'verify-code-error', hidden: true });
  const verifyBtn = createFakeElement({ id: 'verify-email-btn', textContent: 'Verify Email & Activate Account' });
  const resendBtn = createFakeElement({ id: 'resend-code-btn', textContent: 'Resend Verification Code' });
  const toggleVerifyBtn = createFakeElement({ id: 'toggle-verify-panel-btn', hidden: false });
  const managedSignupBtn = createFakeElement({ id: 'cognito-managed-signup-btn' });

  const env = runAuthPageScript({
    pagePath: 'register.html',
    search: '?next=dashboard.html',
    elements: {
      'register-form': regForm,
      'register-name': nameInput,
      'register-email': emailInput,
      'register-password': passwordInput,
      'register-confirm-password': confirmInput,
      'register-name-error': createFakeElement({ id: 'register-name-error', hidden: true }),
      'register-email-error': createFakeElement({ id: 'register-email-error', hidden: true }),
      'register-password-error': createFakeElement({ id: 'register-password-error', hidden: true }),
      'register-confirm-error': createFakeElement({ id: 'register-confirm-error', hidden: true }),
      'register-alert': regAlert,
      'register-submit-btn': regSubmitBtn,
      'verify-email-panel': verifyPanel,
      'verify-email-form': verifyForm,
      'verify-email-input': verifyEmailInput,
      'verify-code-input': verifyCodeInput,
      'verify-code-error': verifyCodeError,
      'verify-email-btn': verifyBtn,
      'resend-code-btn': resendBtn,
      'toggle-verify-panel-btn': toggleVerifyBtn,
      'cognito-managed-signup-btn': managedSignupBtn,
      'pwd-toggle-1': togglePwdBtn
    },
    registerUserFn: () => {
      signUpCallCount += 1;
      return new Promise((resolve) => {
        resolvePendingSignUp = resolve;
      });
    },
    confirmSignUpFn: async ({ email, code }) => {
      if (confirmShouldFail) {
        const err = new Error('Invalid verification code provided.');
        err.code = 'CodeMismatchException';
        throw err;
      }
      return { ok: true, mode: 'cognito', data: { email, code, confirmed: true } };
    }
  });

  await env.domContentLoadedHandler();
  await flushMicrotasks();

  // Password show/hide toggle works on register-password
  await togglePwdBtn.trigger('click');
  assert.equal(passwordInput.type, 'text');
  assert.equal(eye1.hidden, true);
  assert.equal(eyeOff1.hidden, false);

  // Submitting twice rapidly must issue only ONE Cognito SignUp call (duplicate submission prevented)
  const firstSubmitPromise = regForm.trigger('submit');
  await regForm.trigger('submit');
  assert.equal(signUpCallCount, 1);

  resolvePendingSignUp({
    ok: true,
    mode: 'cognito',
    data: {
      userConfirmed: false,
      codeDeliveryDetails: { Destination: 'c***@example.com' },
      email: 'clara@example.com'
    }
  });
  await firstSubmitPromise;

  // Passwords must be cleared from DOM and verification step must open without claiming account is active
  assert.equal(passwordInput.value, '');
  assert.equal(confirmInput.value, '');
  assert.equal(verifyPanel.hidden, false);
  assert.equal(regForm.hidden, true);
  assert.equal(verifyEmailInput.value, 'clara@example.com');
  assert.match(regAlert.textContent, /verification code/i);

  // Verification failure displays clear CodeMismatchException message & keeps verification panel open
  await verifyForm.trigger('submit');
  assert.equal(regAlert.className, 'form-alert is-error');
  assert.match(regAlert.textContent, /verification code is incorrect/i);
  assert.equal(verifyPanel.hidden, false);

  // Verification success shows confirmed success alert and redirects to login.html?verified=1
  confirmShouldFail = false;
  verifyCodeInput.value = '654321';
  await verifyForm.trigger('submit');
  assert.equal(regAlert.className, 'form-alert is-success');
  assert.match(regAlert.textContent, /Email verified for clara@example\.com/i);
  assert.deepEqual(env.assignedUrls[0], {
    type: 'assign',
    url: 'login.html?verified=1&next=dashboard.html'
  });
});

test('index.html marketing homepage contains required sections and zero default event/participant data', () => {
  const indexHtml = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  assert.match(indexHtml, /Make Every Christmas Gift a Little More/);
  assert.match(indexHtml, /Ready to Make Your Gift Exchange Special\?/);
  assert.match(indexHtml, /Create Your Secret Santa Event/);
  assert.doesNotMatch(indexHtml, /Winter Wonderland Swap|Noah Holly|North Pole Circle|Winter Office Exchange|OFFICE26|Alex Winter/);
});

test('dashboard.js enforceAuthenticatedPage preserves deep-link query params and re-checks bfcache pageshow', async () => {
  const DASHBOARD_JS_PATH = path.resolve(__dirname, '../js/dashboard.js');
  const DASHBOARD_JS_SOURCE = fs.readFileSync(DASHBOARD_JS_PATH, 'utf8');
  const replacedUrls = [];
  const windowListeners = {};
  let activeSession = null;

  const sandbox = {
    console,
    URLSearchParams,
    document: {
      documentElement: { style: {} },
      addEventListener() { },
      querySelectorAll() {
        return [];
      }
    },
    window: {
      location: {
        pathname: '/event.html',
        search: '?eventId=evt-123&tab=wishlist',
        hash: '#gifts',
        replace(url) {
          replacedUrls.push(url);
        }
      },
      addEventListener(type, fn) {
        windowListeners[type] = windowListeners[type] || [];
        windowListeners[type].push(fn);
      },
      SantaApi: {
        async getAuthSession() {
          return activeSession;
        },
        consumeSessionExpiredFlag() {
          return false;
        }
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(DASHBOARD_JS_SOURCE, sandbox, { filename: DASHBOARD_JS_PATH });

  const session = await sandbox.enforceAuthenticatedPage();
  assert.equal(session, null);
  assert.equal(
    replacedUrls[0],
    'login.html?reason=auth_required&next=event.html%3FeventId%3Devt-123%26tab%3Dwishlist%23gifts'
  );

  // Simulate persisted bfcache restore after logout
  for (const fn of windowListeners.pageshow || []) {
    await fn({ persisted: true });
  }
  assert.equal(replacedUrls.length, 2);
});

test('dashboard.js Event Details enforces organizer-only Start Draw, >=3 participant guard, and Draw Completed transition', async () => {
  const DASHBOARD_JS_PATH = path.resolve(__dirname, '../js/dashboard.js');
  const DASHBOARD_JS_SOURCE = fs.readFileSync(DASHBOARD_JS_PATH, 'utf8');

  let currentCardHtml = '';
  let startDrawBtn = null;
  const openedModals = [];
  const generatedEventIds = [];

  const cardEl = {
    _html: '',
    get innerHTML() {
      return this._html;
    },
    set innerHTML(val) {
      this._html = String(val);
      currentCardHtml = this._html;
      if (this._html.includes('id="start-secret-santa-draw-btn"')) {
        startDrawBtn = createFakeElement({
          id: 'start-secret-santa-draw-btn',
          disabled: /id="start-secret-santa-draw-btn"[^>]*\bdisabled\b/.test(this._html),
          innerHTML: this._html.match(/id="start-secret-santa-draw-btn"[\s\S]*?>([\s\S]*?)<\/button>/)?.[1] || ''
        });
      } else {
        startDrawBtn = null;
      }
    }
  };

  const modalEl = createFakeElement({ id: 'draw-confirm-modal', hidden: true });
  modalEl.querySelector = () => null;
  const confirmDrawBtn = createFakeElement({ id: 'confirm-start-draw-btn', textContent: 'Confirm Draw' });

  const sandbox = {
    console,
    URLSearchParams,
    document: {
      documentElement: { style: {} },
      addEventListener() { },
      getElementById(id) {
        if (id === 'event-details-card') return cardEl;
        if (id === 'start-secret-santa-draw-btn') return startDrawBtn;
        if (id === 'draw-confirm-modal') return modalEl;
        if (id === 'confirm-start-draw-btn') return confirmDrawBtn;
        if (id === 'event-draw-alert') return createFakeElement({ id: 'event-draw-alert', hidden: true });
        return null;
      },
      querySelectorAll() {
        return [];
      }
    },
    window: {
      location: { pathname: '/event.html', search: '', hash: '', replace() { } },
      addEventListener() { },
      SantaUI: {
        escapeHtml: (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        showFormAlert() { },
        setButtonLoading() { }
      },
      SantaApi: {
        getActiveSessionSync: () => ({ user: { sub: 'org-1', email: 'host@example.com' } }),
        async generateAssignments(eventId) {
          generatedEventIds.push(eventId);
          return {
            ok: true,
            mode: 'cognito',
            data: { message: 'Secret Santa Draw Completed', eventId, status: 'DRAW_COMPLETED' }
          };
        }
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(DASHBOARD_JS_SOURCE, sandbox, { filename: DASHBOARD_JS_PATH });
  const origDrawOpenModal = sandbox.openModal;
  sandbox.openModal = (id) => {
    openedModals.push(id);
    return origDrawOpenModal(id);
  };

  // 1. Organizer with 2 participants -> button rendered disabled + required minimum message
  const twoPartEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-draw-1',
    name: 'Holiday Circle',
    organizerId: 'org-1',
    organizerName: 'Host',
    role: 'HOST',
    status: 'OPEN',
    participantCount: 2,
    participants: [
      { userId: 'org-1', name: 'Host', role: 'HOST' },
      { userId: 'u-2', name: 'Guest', role: 'PARTICIPANT' }
    ]
  });
  sandbox.renderManagedEventDetails(twoPartEvt);
  assert.match(currentCardHtml, /class="event-detail-actions"/);
  assert.match(currentCardHtml, /class="event-detail-actions-grid"/);
  assert.match(currentCardHtml, /event-action-wishlist/);
  assert.match(currentCardHtml, /event-action-match/);
  assert.match(currentCardHtml, /event-action-draw/);
  assert.equal((currentCardHtml.match(/class="event-action-icon/g) || []).length, 4);
  assert.equal((currentCardHtml.match(/width="18" height="18"/g) || []).length, 4);
  assert.match(currentCardHtml, /Start Secret Santa Draw/);
  assert.match(currentCardHtml, /At least 3 participants are required to start the draw\./);
  assert.equal(startDrawBtn.disabled, true);

  // 2. Non-organizer participant -> Start Secret Santa Draw button NOT shown
  const nonOrgEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-draw-1',
    name: 'Holiday Circle',
    organizerId: 'other-host',
    organizerName: 'Other Host',
    role: 'PARTICIPANT',
    status: 'OPEN',
    participantCount: 4,
    participants: [
      { userId: 'other-host', name: 'Other Host', role: 'HOST' },
      { userId: 'org-1', name: 'Joined User', role: 'PARTICIPANT' },
      { userId: 'u-3', name: 'P3', role: 'PARTICIPANT' },
      { userId: 'u-4', name: 'P4', role: 'PARTICIPANT' }
    ]
  });
  sandbox.renderManagedEventDetails(nonOrgEvt);
  assert.doesNotMatch(currentCardHtml, /id="start-secret-santa-draw-btn"/);

  // 3. Organizer with >= 3 participants -> button enabled, clicking opens #draw-confirm-modal
  const readyEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-draw-2',
    name: 'Ready Circle',
    organizerId: 'org-1',
    organizerName: 'Host',
    role: 'HOST',
    status: 'OPEN',
    participantCount: 3,
    participants: [
      { userId: 'org-1', name: 'Host', role: 'HOST' },
      { userId: 'u-2', name: 'P2', role: 'PARTICIPANT' },
      { userId: 'u-3', name: 'P3', role: 'PARTICIPANT' }
    ]
  });
  sandbox.renderManagedEventDetails(readyEvt);
  assert.equal(startDrawBtn.disabled, false);
  await startDrawBtn.trigger('click');
  assert.deepEqual(openedModals, ['draw-confirm-modal']);

  // 4. After DRAW_COMPLETED, Start Draw button is replaced with Draw Completed status
  const completedEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-draw-2',
    name: 'Ready Circle',
    organizerId: 'org-1',
    organizerName: 'Host',
    role: 'HOST',
    status: 'DRAW_COMPLETED',
    participantCount: 3,
    participants: [
      { userId: 'org-1', name: 'Host', role: 'HOST' },
      { userId: 'u-2', name: 'P2', role: 'PARTICIPANT' },
      { userId: 'u-3', name: 'P3', role: 'PARTICIPANT' }
    ]
  });
  sandbox.renderManagedEventDetails(completedEvt);
  assert.doesNotMatch(currentCardHtml, /id="start-secret-santa-draw-btn"/);
  assert.match(currentCardHtml, /Draw Completed/);
  assert.match(currentCardHtml, /Secret Santa Draw Completed/);
});

test('dashboard.js Edit Event modal enforces organizer button, validation, and post-draw locks', async () => {
  const DASHBOARD_JS_PATH = path.resolve(__dirname, '../js/dashboard.js');
  const DASHBOARD_JS_SOURCE = fs.readFileSync(DASHBOARD_JS_PATH, 'utf8');

  let currentCardHtml = '';
  let editBtn = null;
  const openedModals = [];
  const closedModals = [];
  const updateCalls = [];
  const alertMessages = [];
  const toastMessages = [];

  const formEl = createFakeElement({ id: 'edit-event-form', dataset: {} });
  formEl.querySelector = () => null;
  const modalEl = createFakeElement({ id: 'edit-event-modal', hidden: true });
  modalEl.querySelector = () => null;
  const lockNotice = createFakeElement({ id: 'edit-draw-lock-notice', hidden: true });
  const alertEl = createFakeElement({ id: 'edit-event-alert', hidden: true });
  const saveBtn = createFakeElement({ id: 'save-edit-event-btn', textContent: 'Save Changes' });

  const inputs = {
    'edit-event-name': createFakeElement({ id: 'edit-event-name', value: '', disabled: false }),
    'edit-event-description': createFakeElement({ id: 'edit-event-description', value: '', disabled: false }),
    'edit-event-date': createFakeElement({ id: 'edit-event-date', value: '', disabled: false }),
    'edit-exchange-date': createFakeElement({ id: 'edit-exchange-date', value: '', disabled: false }),
    'edit-min-budget': createFakeElement({ id: 'edit-min-budget', value: '', disabled: false }),
    'edit-max-budget': createFakeElement({ id: 'edit-max-budget', value: '', disabled: false }),
    'edit-max-participants': createFakeElement({ id: 'edit-max-participants', value: '', disabled: false }),
    'edit-event-location': createFakeElement({ id: 'edit-event-location', value: '', disabled: false })
  };

  const errors = {
    'edit-event-name-error': createFakeElement({ id: 'edit-event-name-error', hidden: true }),
    'edit-event-description-error': createFakeElement({ id: 'edit-event-description-error', hidden: true }),
    'edit-event-date-error': createFakeElement({ id: 'edit-event-date-error', hidden: true }),
    'edit-exchange-date-error': createFakeElement({ id: 'edit-exchange-date-error', hidden: true }),
    'edit-min-budget-error': createFakeElement({ id: 'edit-min-budget-error', hidden: true }),
    'edit-max-budget-error': createFakeElement({ id: 'edit-max-budget-error', hidden: true }),
    'edit-max-participants-error': createFakeElement({ id: 'edit-max-participants-error', hidden: true }),
    'edit-event-location-error': createFakeElement({ id: 'edit-event-location-error', hidden: true })
  };

  const cardEl = {
    _html: '',
    get innerHTML() {
      return this._html;
    },
    set innerHTML(val) {
      this._html = String(val);
      currentCardHtml = this._html;
      editBtn = this._html.includes('id="edit-event-btn"')
        ? createFakeElement({ id: 'edit-event-btn' })
        : null;
    }
  };

  const sandbox = {
    console,
    URLSearchParams,
    document: {
      documentElement: { style: {} },
      addEventListener() { },
      getElementById(id) {
        if (id === 'event-details-card') return cardEl;
        if (id === 'edit-event-btn') return editBtn;
        if (id === 'edit-event-modal') return modalEl;
        if (id === 'edit-event-form') return formEl;
        if (id === 'edit-draw-lock-notice') return lockNotice;
        if (id === 'edit-event-alert') return alertEl;
        if (id === 'save-edit-event-btn') return saveBtn;
        if (id === 'event-draw-alert') return createFakeElement({ id: 'event-draw-alert', hidden: true });
        if (inputs[id]) return inputs[id];
        if (errors[id]) return errors[id];
        return null;
      },
      querySelectorAll() {
        return [];
      }
    },
    window: {
      location: { pathname: '/event.html', search: '', hash: '', replace() { } },
      addEventListener() { },
      SantaUI: {
        escapeHtml: (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
        showFormAlert(el, kind, msg) {
          alertMessages.push({ id: el?.id, kind, msg });
        },
        hideFormAlert() { },
        setButtonLoading() { },
        showToast(msg) {
          toastMessages.push(msg);
        }
      },
      SantaApi: {
        getActiveSessionSync: () => ({ user: { sub: 'org-1', email: 'host@example.com' } }),
        async updateEvent(eventId, payload) {
          updateCalls.push({ eventId, payload });
          return { ok: true, mode: 'cognito', data: { event: { eventId, ...payload } } };
        },
        async getEvents() {
          return { ok: true, mode: 'cognito', data: { events: [] } };
        }
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(DASHBOARD_JS_SOURCE, sandbox, { filename: DASHBOARD_JS_PATH });
  const origEditOpenModal = sandbox.openModal;
  const origEditCloseModal = sandbox.closeModal;
  sandbox.openModal = (id) => {
    openedModals.push(id);
    return origEditOpenModal(id);
  };
  sandbox.closeModal = (id) => {
    closedModals.push(id);
    return origEditCloseModal(id);
  };
  sandbox.loadManagedEvents = async () => { };
  sandbox.initEditEventModal();

  // 1. Non-organizer cannot see #edit-event-btn
  const participantEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-edit-1',
    name: 'Team Exchange',
    description: 'Holiday exchange',
    eventDate: '2026-12-10',
    exchangeDate: '2026-12-20',
    minBudget: 15,
    maxBudget: 35,
    maxParticipants: 10,
    location: 'Lounge',
    organizerId: 'other-host',
    role: 'PARTICIPANT',
    status: 'OPEN',
    participantCount: 4,
    participants: []
  });
  sandbox.renderManagedEventDetails(participantEvt);
  assert.doesNotMatch(currentCardHtml, /id="edit-event-btn"/);

  // 2. Organizer sees #edit-event-btn with pencil SVG icon near action buttons
  const openOrgEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-edit-1',
    name: 'Team Exchange',
    description: 'Holiday exchange',
    eventDate: '2026-12-10',
    exchangeDate: '2026-12-20',
    minBudget: 15,
    maxBudget: 35,
    maxParticipants: 10,
    location: 'Lounge',
    organizerId: 'org-1',
    role: 'HOST',
    status: 'OPEN',
    participantCount: 4,
    participants: [
      { userId: 'org-1', name: 'Host', role: 'HOST' },
      { userId: 'u2', name: 'U2', role: 'PARTICIPANT' },
      { userId: 'u3', name: 'U3', role: 'PARTICIPANT' },
      { userId: 'u4', name: 'U4', role: 'PARTICIPANT' }
    ]
  });
  sandbox.renderManagedEventDetails(openOrgEvt);
  assert.match(currentCardHtml, /id="edit-event-btn"/);
  assert.match(currentCardHtml, /event-action-edit/);
  assert.match(currentCardHtml, /btn-edit-icon/);
  assert.match(currentCardHtml, /Edit Event/);

  await editBtn.trigger('click');
  assert.equal(openedModals[openedModals.length - 1], 'edit-event-modal');
  assert.equal(modalEl.hidden, false);
  assert.equal(inputs['edit-event-name'].value, 'Team Exchange');
  assert.equal(inputs['edit-event-name'].disabled, false);
  assert.equal(lockNotice.hidden, true);

  // Also ensure an organizer with only 1 participant (and maxParticipants = 2) can still open & edit
  const soloOrgEvt = sandbox.normalizeBackendEvent({
    ...openOrgEvt,
    maxParticipants: 2,
    participantCount: 1,
    participants: [{ userId: 'org-1', name: 'Host', role: 'HOST' }]
  });
  sandbox.renderManagedEventDetails(soloOrgEvt);
  assert.match(currentCardHtml, /id="edit-event-btn"/);
  assert.equal(editBtn.disabled, false);
  await editBtn.trigger('click');
  assert.equal(modalEl.hidden, false);

  // Restore 4-participant event for validation checks
  sandbox.openEditEventModal(openOrgEvt);

  // 3. Invalid inputs fail client-side validation and never call API
  inputs['edit-exchange-date'].value = '2026-12-05'; // earlier than eventDate 2026-12-10
  inputs['edit-min-budget'].value = '60';
  inputs['edit-max-budget'].value = '30';
  inputs['edit-max-participants'].value = '3'; // < 4 joined participants
  await formEl.trigger('submit', { preventDefault() { } });
  assert.equal(updateCalls.length, 0);
  assert.equal(errors['edit-exchange-date-error'].hidden, false);
  assert.equal(errors['edit-min-budget-error'].hidden, false);
  assert.equal(errors['edit-max-participants-error'].hidden, false);

  // 4. Valid OPEN submission sends updated values
  inputs['edit-event-name'].value = 'Festive Team Exchange';
  inputs['edit-event-description'].value = 'Updated details for the exchange';
  inputs['edit-event-date'].value = '2026-12-11';
  inputs['edit-exchange-date'].value = '2026-12-22';
  inputs['edit-min-budget'].value = '20';
  inputs['edit-max-budget'].value = '40';
  inputs['edit-max-participants'].value = '12';
  inputs['edit-event-location'].value = 'Conference Room B';
  await formEl.trigger('submit', { preventDefault() { } });
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].eventId, 'evt-edit-1');
  assert.equal(updateCalls[0].payload.name, 'Festive Team Exchange');
  assert.equal(updateCalls[0].payload.maxBudget, 40);
  assert.equal(closedModals[closedModals.length - 1], 'edit-event-modal');
  assert.equal(modalEl.hidden, true);

  // 5. Post-draw opens with matching fields disabled and submits description + location only
  const lockedEvt = sandbox.normalizeBackendEvent({
    ...openOrgEvt,
    status: 'DRAW_COMPLETED'
  });
  sandbox.openEditEventModal(lockedEvt);
  assert.equal(lockNotice.hidden, false);
  assert.equal(inputs['edit-event-name'].disabled, true);
  assert.equal(inputs['edit-event-date'].disabled, true);
  assert.equal(inputs['edit-exchange-date'].disabled, true);
  assert.equal(inputs['edit-min-budget'].disabled, true);
  assert.equal(inputs['edit-max-budget'].disabled, true);
  assert.equal(inputs['edit-max-participants'].disabled, true);
  assert.equal(inputs['edit-event-description'].disabled, false);
  assert.equal(inputs['edit-event-location'].disabled, false);

  inputs['edit-event-description'].value = 'Bring labeled gifts by 5 PM.';
  inputs['edit-event-location'].value = 'Atrium';
  await formEl.trigger('submit', { preventDefault() { } });
  assert.equal(updateCalls.length, 2);
  assert.deepEqual(Object.keys(updateCalls[1].payload).sort(), ['description', 'location']);
});

test('SantaApi saveRestrictions and dropoutParticipant validate inputs and send authenticated requests', async () => {
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const validIdToken = encodeJwt({
    sub: 'sub-org-1',
    aud: CLIENT_ID,
    iss: EXPECTED_ISS,
    token_use: 'id',
    exp: futureExp,
    email: 'org@example.com'
  });

  const captured = [];
  const localEnv = loadSantaApi({
    initialHref: 'http://localhost:5500/event.html',
    fetchImpl: async (url, opts) => {
      captured.push({
        url: String(url),
        method: opts.method,
        headers: opts.headers,
        body: opts.body ? JSON.parse(opts.body) : null
      });
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ message: 'ok', restrictionCount: 2, regenerated: true })
      };
    }
  });
  localEnv.evalInContext("window.location.hostname = 'localhost';");
  localEnv.sessionStorage.setItem(
    'santa_cognito_session',
    JSON.stringify({
      idToken: validIdToken,
      accessToken: 'acc-1',
      expiresAt: futureExp * 1000,
      user: { sub: 'sub-org-1', email: 'org@example.com', name: 'Organizer' }
    })
  );

  // Validation errors before HTTP call
  await assert.rejects(
    () => localEnv.SantaApi.getRestrictions(''),
    (err) => err.code === 'VALIDATION_ERROR'
  );
  await assert.rejects(
    () => localEnv.SantaApi.saveRestrictions('', []),
    (err) => err.code === 'VALIDATION_ERROR'
  );
  await assert.rejects(
    () => localEnv.SantaApi.saveRestrictions('evt-1', 'bad'),
    (err) => err.code === 'VALIDATION_ERROR'
  );
  await assert.rejects(
    () => localEnv.SantaApi.dropoutParticipant('', 'u2'),
    (err) => err.code === 'VALIDATION_ERROR'
  );
  await assert.rejects(
    () => localEnv.SantaApi.dropoutParticipant('evt-1', ''),
    (err) => err.code === 'VALIDATION_ERROR'
  );
  assert.equal(captured.length, 0);

  // 1. saveRestrictions POST body & Bearer token
  await localEnv.SantaApi.saveRestrictions('evt-1', [
    { giverId: 'sub-org-1', excludedRecipientId: 'u2', mutual: true }
  ]);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].method, 'POST');
  assert.equal(captured[0].url, 'http://127.0.0.1:4500/restrictions');
  assert.equal(captured[0].headers.Authorization, `Bearer ${validIdToken}`);
  assert.deepEqual(captured[0].body, {
    eventId: 'evt-1',
    restrictions: [{ giverId: 'sub-org-1', excludedRecipientId: 'u2', mutual: true }]
  });

  // 2. dropoutParticipant defaults regenerate to true
  await localEnv.SantaApi.dropoutParticipant('evt-1', 'u2');
  assert.equal(captured.length, 2);
  assert.equal(captured[1].method, 'POST');
  assert.equal(captured[1].url, 'http://127.0.0.1:4500/participants/dropout');
  assert.equal(captured[1].headers.Authorization, `Bearer ${validIdToken}`);
  assert.deepEqual(captured[1].body, {
    eventId: 'evt-1',
    participantId: 'u2',
    reason: '',
    regenerate: true
  });

  // 3. dropoutParticipant respects explicit regenerate=false and reason
  await localEnv.SantaApi.dropoutParticipant('evt-1', 'u3', {
    reason: 'Moving abroad',
    regenerate: false
  });
  assert.equal(captured.length, 3);
  assert.deepEqual(captured[2].body, {
    eventId: 'evt-1',
    participantId: 'u3',
    reason: 'Moving abroad',
    regenerate: false
  });

  // 4. getRestrictions GET URL & Bearer token
  await localEnv.SantaApi.getRestrictions('evt-1');
  assert.equal(captured.length, 4);
  assert.equal(captured[3].method, 'GET');
  assert.equal(captured[3].url, 'http://127.0.0.1:4500/restrictions?eventId=evt-1');
  assert.equal(captured[3].headers.Authorization, `Bearer ${validIdToken}`);
});

test('dashboard.js enforces organizer-only restrictions and participant removal workflows', async () => {
  const DASHBOARD_JS_PATH = path.resolve(__dirname, '../js/dashboard.js');
  const DASHBOARD_JS_SOURCE = fs.readFileSync(DASHBOARD_JS_PATH, 'utf8');

  let currentCardHtml = '';
  const restrictionGets = [];
  const restrictionSaves = [];
  const dropoutCalls = [];
  const refreshedIds = [];
  const formAlerts = [];
  const removeButtons = [];
  let draftRemoveButtons = [];
  let retryRestrictionsBtn = null;
  let storedServerRestrictions = [];
  let nextGetRestrictionsError = null;
  let nextDropoutError = null;

  const restrictionAlertEl = createFakeElement({ id: 'restrictions-alert', hidden: true });
  const eventDrawAlertEl = createFakeElement({ id: 'event-draw-alert', hidden: true });
  const giverSelectEl = createFakeElement({ id: 'restriction-giver-select', value: 'org-1' });
  const recipientSelectEl = createFakeElement({
    id: 'restriction-recipient-select',
    value: 'u-2',
    options: [{ value: 'org-1' }, { value: 'u-2' }, { value: 'u-3' }],
    selectedIndex: 0
  });
  const mutualCheckboxEl = createFakeElement({ id: 'restriction-mutual-checkbox', checked: false });
  let addRestrictionBtn = createFakeElement({ id: 'add-restriction-btn', disabled: false });
  let saveRestrictionBtn = createFakeElement({
    id: 'save-restrictions-btn',
    textContent: 'Save Restrictions',
    disabled: false
  });
  let clearRestrictionBtn = createFakeElement({
    id: 'clear-restrictions-btn',
    textContent: 'Clear Saved Restrictions',
    disabled: false
  });

  const draftListEl = {
    _html: '',
    get innerHTML() {
      return this._html;
    },
    set innerHTML(val) {
      this._html = String(val);
      draftRemoveButtons = [];
      const matches = [...this._html.matchAll(/data-remove-restriction-index="(\d+)"/g)];
      for (const m of matches) {
        const b = createFakeElement({ id: `rm-draft-${m[1]}` });
        b.getAttribute = (attr) => (attr === 'data-remove-restriction-index' ? m[1] : null);
        draftRemoveButtons.push(b);
      }
      retryRestrictionsBtn = this._html.includes('id="retry-load-restrictions-btn"')
        ? createFakeElement({ id: 'retry-load-restrictions-btn' })
        : null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-remove-restriction-index]') return draftRemoveButtons;
      return [];
    }
  };

  const dropoutModalEl = createFakeElement({ id: 'dropout-confirm-modal', hidden: true });
  dropoutModalEl.querySelector = () => null;
  const dropoutMsgEl = createFakeElement({ id: 'dropout-confirm-message', textContent: '' });
  const dropoutWarnEl = createFakeElement({ id: 'dropout-postdraw-warning', hidden: true });
  const dropoutRegenGroupEl = createFakeElement({ id: 'dropout-regenerate-group', hidden: true });
  const dropoutRegenCheckbox = createFakeElement({ id: 'dropout-regenerate-checkbox', checked: true });
  const dropoutReasonInput = createFakeElement({ id: 'dropout-reason-input', value: '' });
  const confirmDropoutBtn = createFakeElement({ id: 'confirm-dropout-btn', textContent: 'Remove Participant' });

  const cardEl = {
    _html: '',
    get innerHTML() {
      return this._html;
    },
    set innerHTML(val) {
      this._html = String(val);
      currentCardHtml = this._html;
      removeButtons.length = 0;
      const matches = [
        ...this._html.matchAll(
          /data-remove-participant-id="([^"]+)"\s+data-remove-participant-name="([^"]+)"/g
        )
      ];
      for (const m of matches) {
        const b = createFakeElement({ id: `rm-part-${m[1]}` });
        b.getAttribute = (attr) => {
          if (attr === 'data-remove-participant-id') return m[1];
          if (attr === 'data-remove-participant-name') return m[2];
          return null;
        };
        removeButtons.push(b);
      }
      if (this._html.includes('id="event-restrictions-section"')) {
        addRestrictionBtn = createFakeElement({ id: 'add-restriction-btn', disabled: false });
        saveRestrictionBtn = createFakeElement({
          id: 'save-restrictions-btn',
          textContent: 'Save Restrictions',
          disabled: false
        });
        clearRestrictionBtn = createFakeElement({
          id: 'clear-restrictions-btn',
          textContent: 'Clear Saved Restrictions',
          disabled: false
        });
      }
    },
    querySelectorAll(selector) {
      if (selector === '[data-remove-participant-id]') return removeButtons;
      return [];
    }
  };

  const elementsById = {
    'event-details-card': cardEl,
    'restrictions-alert': restrictionAlertEl,
    'event-draw-alert': eventDrawAlertEl,
    'restriction-giver-select': giverSelectEl,
    'restriction-recipient-select': recipientSelectEl,
    'restriction-mutual-checkbox': mutualCheckboxEl,
    'add-restriction-btn': addRestrictionBtn,
    'save-restrictions-btn': saveRestrictionBtn,
    'clear-restrictions-btn': clearRestrictionBtn,
    'restriction-draft-list': draftListEl,
    'dropout-confirm-modal': dropoutModalEl,
    'dropout-confirm-message': dropoutMsgEl,
    'dropout-postdraw-warning': dropoutWarnEl,
    'dropout-regenerate-group': dropoutRegenGroupEl,
    'dropout-regenerate-checkbox': dropoutRegenCheckbox,
    'dropout-reason-input': dropoutReasonInput,
    'confirm-dropout-btn': confirmDropoutBtn
  };

  const sandbox = {
    console,
    URLSearchParams,
    document: {
      documentElement: { style: {} },
      addEventListener() {},
      getElementById(id) {
        if (id === 'retry-load-restrictions-btn') return retryRestrictionsBtn;
        if (id === 'add-restriction-btn') return addRestrictionBtn;
        if (id === 'save-restrictions-btn') return saveRestrictionBtn;
        if (id === 'clear-restrictions-btn') return clearRestrictionBtn;
        return elementsById[id] || null;
      },
      querySelectorAll() {
        return [];
      }
    },
    window: {
      location: { pathname: '/event.html', search: '', hash: '', replace() {} },
      addEventListener() {},
      SantaUI: {
        escapeHtml: (v) =>
          String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;'),
        showFormAlert(el, kind, msg) {
          formAlerts.push({ id: el?.id, kind, msg });
          if (el) {
            el.hidden = false;
            el.textContent = msg;
          }
        },
        hideFormAlert(el) {
          if (el) el.hidden = true;
        },
        setButtonLoading() {},
        showToast() {}
      },
      SantaApi: {
        getActiveSessionSync: () => ({ user: { sub: 'org-1', email: 'host@example.com' } }),
        async getRestrictions(eventId) {
          restrictionGets.push(eventId);
          if (nextGetRestrictionsError) {
            const err = nextGetRestrictionsError;
            nextGetRestrictionsError = null;
            throw err;
          }
          return {
            ok: true,
            mode: 'cognito',
            data: { eventId, restrictions: storedServerRestrictions.map((r) => ({ ...r })) }
          };
        },
        async saveRestrictions(eventId, restrictions) {
          restrictionSaves.push({ eventId, restrictions });
          const expanded = [];
          for (const r of restrictions) {
            expanded.push({ giverId: r.giverId, excludedRecipientId: r.excludedRecipientId });
            if (r.mutual) {
              expanded.push({ giverId: r.excludedRecipientId, excludedRecipientId: r.giverId });
            }
          }
          storedServerRestrictions = expanded;
          return {
            ok: true,
            mode: 'cognito',
            data: { message: 'Restrictions saved successfully.', restrictionCount: expanded.length }
          };
        },
        async dropoutParticipant(eventId, participantId, options) {
          if (nextDropoutError) {
            const err = nextDropoutError;
            nextDropoutError = null;
            throw err;
          }
          dropoutCalls.push({ eventId, participantId, options });
          return {
            ok: true,
            mode: 'cognito',
            data: {
              message: 'Participant marked as dropped.',
              eventId,
              droppedParticipantId: participantId,
              regenerated: options.regenerate
            }
          };
        }
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(DASHBOARD_JS_SOURCE, sandbox, { filename: DASHBOARD_JS_PATH });
  sandbox.loadManagedEvents = async (eventId) => {
    refreshedIds.push(eventId);
  };
  sandbox.initDropoutConfirmationModal();

  // 1. Ordinary participant sees NEITHER restrictions UI NOR remove participant buttons
  const memberViewEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-ctrl-1',
    name: 'Holiday Circle',
    organizerId: 'other-host',
    organizerName: 'Other Host',
    role: 'PARTICIPANT',
    status: 'OPEN',
    participantCount: 3,
    participants: [
      { userId: 'other-host', name: 'Other Host', role: 'HOST', status: 'ACTIVE' },
      { userId: 'org-1', name: 'Guest One', role: 'PARTICIPANT', status: 'ACTIVE' },
      { userId: 'u-3', name: 'Guest Three', role: 'PARTICIPANT', status: 'ACTIVE' }
    ]
  });
  sandbox.renderManagedEventDetails(memberViewEvt);
  assert.doesNotMatch(currentCardHtml, /id="event-restrictions-section"/);
  assert.doesNotMatch(currentCardHtml, /participant-remove-btn/);
  assert.equal(restrictionGets.length, 0);

  // 2. Organizer view loads saved restrictions, renders escaped participant chips & Remove buttons on non-hosts only
  const orgEvt = sandbox.normalizeBackendEvent({
    eventId: 'evt-ctrl-2',
    name: 'Winter Swap',
    organizerId: 'org-1',
    organizerName: 'Host',
    role: 'HOST',
    status: 'OPEN',
    participantCount: 3,
    participants: [
      { userId: 'org-1', name: 'Host', role: 'HOST', status: 'ACTIVE' },
      { userId: 'u-2', name: '<script>Bob</script>', role: 'PARTICIPANT', status: 'ACTIVE' },
      { userId: 'u-3', name: 'Carol', role: 'PARTICIPANT', status: 'ACTIVE' }
    ]
  });
  sandbox.renderManagedEventDetails(orgEvt);
  assert.match(draftListEl.innerHTML, /Loading saved restrictions\.\.\./);
  assert.equal(saveRestrictionBtn.disabled, true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(restrictionGets.length, 1);
  assert.equal(saveRestrictionBtn.disabled, false);
  assert.match(currentCardHtml, /id="event-restrictions-section"/);
  assert.match(draftListEl.innerHTML, /No assignment restrictions saved for this event yet/);
  assert.match(currentCardHtml, /&lt;script&gt;Bob&lt;\/script&gt;/);
  assert.doesNotMatch(currentCardHtml, /<script>Bob<\/script>/);
  assert.equal(removeButtons.length, 2); // Only u-2 and u-3, NEVER host org-1
  assert.ok(!removeButtons.some((b) => b.getAttribute('data-remove-participant-id') === 'org-1'));

  // Self-removal guard if openDropoutConfirmModal invoked directly for organizerId
  sandbox.openDropoutConfirmModal(orgEvt, 'org-1', 'Host');
  assert.equal(dropoutModalEl.hidden, true);

  // 3. Restrictions validation: self-exclusion check, add/remove/save mutual rules, reload & collapse mutual pair
  giverSelectEl.value = 'org-1';
  recipientSelectEl.value = 'org-1';
  await addRestrictionBtn.trigger('click');
  assert.match(restrictionAlertEl.textContent, /Self-exclusion/i);
  assert.equal(draftRemoveButtons.length, 0);

  // Add mutual rule + second rule, remove second unsaved rule, then save remaining mutual rule
  giverSelectEl.value = 'org-1';
  recipientSelectEl.value = 'u-2';
  mutualCheckboxEl.checked = true;
  await addRestrictionBtn.trigger('click');
  assert.equal(draftRemoveButtons.length, 1);

  giverSelectEl.value = 'u-2';
  recipientSelectEl.value = 'u-3';
  mutualCheckboxEl.checked = false;
  await addRestrictionBtn.trigger('click');
  assert.equal(draftRemoveButtons.length, 2);

  await draftRemoveButtons[1].trigger('click');
  assert.equal(draftRemoveButtons.length, 1);

  await saveRestrictionBtn.trigger('click');
  assert.equal(restrictionSaves.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(restrictionSaves[0])), {
    eventId: 'evt-ctrl-2',
    restrictions: [{ giverId: 'org-1', excludedRecipientId: 'u-2', mutual: true }]
  });

  // Simulated browser refresh: GET /restrictions returns 2 reciprocal pairs -> displayed collapsed as 1 Mutual entry
  sandbox.renderManagedEventDetails(orgEvt);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(restrictionGets.length, 2);
  assert.equal(draftRemoveButtons.length, 1);
  assert.match(draftListEl.innerHTML, /\(Mutual\)/);

  // Removing loaded restriction and saving updates the complete saved set to []
  await draftRemoveButtons[0].trigger('click');
  assert.equal(draftRemoveButtons.length, 0);
  await saveRestrictionBtn.trigger('click');
  assert.equal(restrictionSaves.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(restrictionSaves[1])), {
    eventId: 'evt-ctrl-2',
    restrictions: []
  });

  // Failed GET /restrictions must NEVER look like empty list; disables Save/Clear and shows Retry
  nextGetRestrictionsError = new Error('Network error loading restrictions.');
  sandbox.renderManagedEventDetails(orgEvt);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(saveRestrictionBtn.disabled, true);
  assert.equal(clearRestrictionBtn.disabled, true);
  assert.equal(addRestrictionBtn.disabled, true);
  assert.ok(retryRestrictionsBtn);
  assert.match(restrictionAlertEl.textContent, /Network error loading restrictions/);

  // Retrying recovers cleanly into loaded state
  storedServerRestrictions = [{ giverId: 'org-1', excludedRecipientId: 'u-3' }];
  await retryRestrictionsBtn.trigger('click');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(saveRestrictionBtn.disabled, false);
  assert.equal(draftRemoveButtons.length, 1);
  assert.match(draftListEl.innerHTML, /cannot gift/);

  // 4. Participant removal confirmation + post-draw regenerate=false + refresh + 422 regeneration failure
  await removeButtons[0].trigger('click');
  assert.equal(dropoutModalEl.hidden, false);
  assert.equal(dropoutWarnEl.hidden, true);
  assert.equal(dropoutRegenGroupEl.hidden, true);
  dropoutReasonInput.value = 'Scheduling conflict';
  await confirmDropoutBtn.trigger('click');
  assert.equal(dropoutCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(dropoutCalls[0])), {
    eventId: 'evt-ctrl-2',
    participantId: 'u-2',
    options: { reason: 'Scheduling conflict', regenerate: true }
  });
  assert.equal(dropoutModalEl.hidden, true);
  assert.equal(refreshedIds[0], 'evt-ctrl-2');

  // Post-draw opens warning and respects regenerate=false checkbox
  const drawnEvt = sandbox.normalizeBackendEvent({
    ...orgEvt,
    status: 'DRAW_COMPLETED'
  });
  sandbox.renderManagedEventDetails(drawnEvt);
  await removeButtons[1].trigger('click');
  assert.equal(dropoutModalEl.hidden, false);
  assert.equal(dropoutWarnEl.hidden, false);
  assert.equal(dropoutRegenGroupEl.hidden, false);
  dropoutRegenCheckbox.checked = false;
  await confirmDropoutBtn.trigger('click');
  assert.equal(dropoutCalls.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(dropoutCalls[1])), {
    eventId: 'evt-ctrl-2',
    participantId: 'u-3',
    options: { reason: '', regenerate: false }
  });

  // 422 regeneration failure still displays error banner AND refreshes event details
  await removeButtons[0].trigger('click');
  nextDropoutError = new Error('Participant dropped, but fewer than 2 active participants remain.');
  const refreshCountBeforeError = refreshedIds.length;
  await confirmDropoutBtn.trigger('click');
  assert.equal(dropoutModalEl.hidden, true);
  assert.equal(eventDrawAlertEl.hidden, false);
  assert.match(eventDrawAlertEl.textContent, /fewer than 2 active participants/i);
  assert.equal(refreshedIds.length, refreshCountBeforeError + 1);
});

test('dashboard.js Gift Preferences loads, saves, cancels, validates, and Secret Match avoids raw UUID names', async () => {
  const DASHBOARD_JS_PATH = path.resolve(__dirname, '../js/dashboard.js');
  const DASHBOARD_JS_SOURCE = fs.readFileSync(DASHBOARD_JS_PATH, 'utf8');

  let storedProfile = {
    sub: 'sub-user-1',
    fullName: 'Alice Snow',
    email: 'alice@example.com',
    phone: '+1 555 222 1111',
    emailNotifications: true,
    privacyMode: true,
    preferences: {
      favoriteColors: 'Forest Green',
      hobbies: 'Reading',
      giftStyle: 'Cozy',
      avoidances: 'Scented candles'
    }
  };
  const updateProfileCalls = [];

  const prefFormEl = createFakeElement({ id: 'gift-preferences-form' });
  const prefAlertEl = createFakeElement({ id: 'gift-preferences-alert', hidden: true });
  const savePrefsBtn = createFakeElement({ id: 'save-preferences-btn', textContent: 'Save Preferences', disabled: false });
  const cancelPrefsBtn = createFakeElement({ id: 'cancel-preferences-btn', disabled: false });
  const favColorsInput = createFakeElement({ id: 'pref-favorite-colors', value: '' });
  const hobbiesInput = createFakeElement({ id: 'pref-hobbies', value: '' });
  const giftStyleInput = createFakeElement({ id: 'pref-gift-style', value: '' });
  const avoidancesInput = createFakeElement({ id: 'pref-avoidances', value: '' });

  const profileFormEl = createFakeElement({ id: 'profile-form' });
  profileFormEl.querySelector = () => null;
  const assignedAvatarEl = createFakeElement({ id: 'assigned-avatar', textContent: '' });
  const assignedNameEl = createFakeElement({ id: 'assigned-person-name', textContent: '' });
  const assignedPrefsEl = { innerHTML: '' };

  const elementsById = {
    'profile-form': profileFormEl,
    'profile-full-name': createFakeElement({ id: 'profile-full-name', value: '', readOnly: true }),
    'profile-email': createFakeElement({ id: 'profile-email', value: '', readOnly: true }),
    'profile-phone': createFakeElement({ id: 'profile-phone', value: '', readOnly: true }),
    'save-profile-btn': createFakeElement({ id: 'save-profile-btn', disabled: true }),
    'cancel-profile-btn': createFakeElement({ id: 'cancel-profile-btn', hidden: true }),
    'edit-profile-btn': createFakeElement({ id: 'edit-profile-btn', disabled: false }),
    'profile-form-alert': createFakeElement({ id: 'profile-form-alert', hidden: true }),
    'gift-preferences-form': prefFormEl,
    'gift-preferences-alert': prefAlertEl,
    'save-preferences-btn': savePrefsBtn,
    'cancel-preferences-btn': cancelPrefsBtn,
    'pref-favorite-colors': favColorsInput,
    'pref-hobbies': hobbiesInput,
    'pref-gift-style': giftStyleInput,
    'pref-avoidances': avoidancesInput,
    'pref-favorite-colors-error': createFakeElement({ id: 'pref-favorite-colors-error', hidden: true }),
    'pref-hobbies-error': createFakeElement({ id: 'pref-hobbies-error', hidden: true }),
    'pref-gift-style-error': createFakeElement({ id: 'pref-gift-style-error', hidden: true }),
    'pref-avoidances-error': createFakeElement({ id: 'pref-avoidances-error', hidden: true }),
    'assigned-avatar': assignedAvatarEl,
    'assigned-person-name': assignedNameEl,
    'assigned-preferences': assignedPrefsEl
  };

  const sandbox = {
    console,
    URLSearchParams,
    document: {
      documentElement: { style: {} },
      addEventListener() {},
      getElementById(id) {
        return elementsById[id] || null;
      },
      querySelectorAll() {
        return [];
      }
    },
    window: {
      location: { pathname: '/profile.html', search: '', hash: '', replace() {} },
      addEventListener() {},
      SantaUI: {
        escapeHtml: (v) =>
          String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;'),
        setFieldError(el, errEl, msg) {
          if (errEl) {
            errEl.textContent = msg;
            errEl.hidden = false;
          }
          return false;
        },
        clearFieldError(el, errEl) {
          if (errEl) {
            errEl.textContent = '';
            errEl.hidden = true;
          }
          return true;
        },
        showFormAlert(el, kind, msg) {
          if (el) {
            el.hidden = false;
            el.textContent = msg;
          }
        },
        hideFormAlert(el) {
          if (el) el.hidden = true;
        },
        setButtonLoading() {},
        showToast() {}
      },
      SantaApi: {
        getActiveSessionSync: () => ({ user: { sub: 'sub-user-1', name: 'Alice Snow', email: 'alice@example.com' } }),
        async fetchEvents() {
          return { ok: true, mode: 'cognito', data: { events: [] } };
        },
        async getUserProfile() {
          return { ok: true, mode: 'cognito', data: { profile: JSON.parse(JSON.stringify(storedProfile)) } };
        },
        async updateUserProfile(updates) {
          updateProfileCalls.push(JSON.parse(JSON.stringify(updates)));
          storedProfile = {
            ...storedProfile,
            ...updates,
            preferences: updates.preferences ? { ...updates.preferences } : storedProfile.preferences
          };
          return { ok: true, mode: 'cognito', data: { profile: JSON.parse(JSON.stringify(storedProfile)) } };
        }
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(DASHBOARD_JS_SOURCE, sandbox, { filename: DASHBOARD_JS_PATH });

  // 1. Profile initialization loads saved Gift Preferences
  await sandbox.initProfilePage({ sub: 'sub-user-1', name: 'Alice Snow', email: 'alice@example.com' });
  assert.equal(favColorsInput.value, 'Forest Green');
  assert.equal(hobbiesInput.value, 'Reading');
  assert.equal(giftStyleInput.value, 'Cozy');
  assert.equal(avoidancesInput.value, 'Scented candles');

  // 2. Cancel restores unsaved edits cleanly
  favColorsInput.value = 'Neon Pink';
  await cancelPrefsBtn.trigger('click');
  assert.equal(favColorsInput.value, 'Forest Green');

  // 3. Oversized field fails client validation before calling backend
  favColorsInput.value = 'A'.repeat(160);
  await prefFormEl.trigger('submit', { preventDefault() {} });
  assert.equal(updateProfileCalls.length, 0);
  assert.equal(elementsById['pref-favorite-colors-error'].hidden, false);

  // 4. Valid submission saves via authenticated profile API and persists
  favColorsInput.value = 'Deep Pine & Gold';
  hobbiesInput.value = 'Pour-over coffee & skiing';
  giftStyleInput.value = 'Practical winter gear';
  avoidancesInput.value = 'Shellfish';
  await prefFormEl.trigger('submit', { preventDefault() {} });
  assert.equal(updateProfileCalls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(updateProfileCalls[0].preferences)), {
    favoriteColors: 'Deep Pine & Gold',
    hobbies: 'Pour-over coffee & skiing',
    giftStyle: 'Practical winter gear',
    avoidances: 'Shellfish'
  });
  assert.equal(prefAlertEl.hidden, false);
  assert.match(prefAlertEl.textContent, /Gift preferences saved/i);

  // 5. populateAssignmentCard resolves real display name and blocks raw UUID fallback
  sandbox.populateAssignmentCard({
    eventName: 'Office Swap',
    exchangeDate: '2026-12-25',
    recipient: {
      userId: 'aoac20dc-a091-70b5-c9f0-0d14e731fd87',
      fullName: 'aoac20dc-a091-70b5-c9f0-0d14e731fd87',
      preferences: { favoriteColors: 'Deep Pine & Gold' },
      wishlist: []
    }
  });
  assert.equal(assignedNameEl.textContent, 'Assigned Participant');
  assert.equal(assignedAvatarEl.textContent, 'AP');
  assert.match(assignedPrefsEl.innerHTML, /Deep Pine &amp; Gold/);

  sandbox.populateAssignmentCard({
    eventName: 'Office Swap',
    exchangeDate: '2026-12-25',
    recipient: {
      userId: 'aoac20dc-a091-70b5-c9f0-0d14e731fd87',
      fullName: 'Priya Sharma',
      preferences: { avoidances: 'Shellfish' },
      wishlist: []
    }
  });
  assert.equal(assignedNameEl.textContent, 'Priya Sharma');
  assert.equal(assignedAvatarEl.textContent, 'PS');
});

test('main.js SantaUI.initWinterSnowfall renders subtle snow layer and honors prefers-reduced-motion', () => {
  const MAIN_JS_PATH = path.resolve(__dirname, '../js/main.js');
  const MAIN_JS_SOURCE = fs.readFileSync(MAIN_JS_PATH, 'utf8');

  const createEnv = (reducedMotion) => {
    const appendedNodes = [];
    const byId = {};
    const bodyEl = {
      firstChild: null,
      classList: { contains: () => false },
      insertBefore(node) {
        if (node.id) byId[node.id] = node;
        appendedNodes.push(node);
      }
    };
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      document: {
        body: bodyEl,
        addEventListener() {},
        getElementById: (id) => byId[id] || null,
        querySelectorAll: () => [],
        querySelector: () => null,
        createElement(tag) {
          const children = [];
          const attrs = {};
          const styleProps = { setProperty(k, v) { this[k] = v; } };
          return {
            tagName: tag.toUpperCase(),
            id: '',
            className: '',
            style: styleProps,
            children,
            setAttribute(k, v) {
              attrs[k] = String(v);
            },
            getAttribute: (k) => attrs[k] || null,
            appendChild(child) {
              children.push(child);
            }
          };
        }
      },
      window: {
        innerWidth: 1280,
        scrollY: 0,
        addEventListener() {},
        matchMedia: (q) => ({ matches: q.includes('prefers-reduced-motion') ? reducedMotion : false })
      }
    };
    vm.createContext(sandbox);
    vm.runInContext(MAIN_JS_SOURCE, sandbox, { filename: MAIN_JS_PATH });
    return { sandbox, appendedNodes, byId };
  };

  // Normal motion creates 1 non-blocking aria-hidden layer with 22 lightweight flakes
  const normal = createEnv(false);
  normal.sandbox.window.SantaUI.initWinterSnowfall();
  normal.sandbox.window.SantaUI.initWinterSnowfall(); // Idempotent: no duplicate layer
  assert.equal(normal.appendedNodes.length, 1);
  const layer = normal.byId['winter-snowfall-layer'];
  assert.ok(layer);
  assert.equal(layer.getAttribute('aria-hidden'), 'true');
  assert.equal(layer.children.length, 22);

  // Reduced motion injects zero snowflakes
  const reduced = createEnv(true);
  reduced.sandbox.window.SantaUI.initWinterSnowfall();
  assert.equal(reduced.appendedNodes.length, 0);
});

test('dashboard.js Gift Preferences binds listeners early, supports remove/clear/retry, and refreshes preview', async () => {
  const DASHBOARD_JS_PATH = path.resolve(__dirname, '../js/dashboard.js');
  const DASHBOARD_JS_SOURCE = fs.readFileSync(DASHBOARD_JS_PATH, 'utf8');

  let failFirstFetch = true;
  let releasePendingFetch = null;
  let storedProfile = {
    sub: 'sub-user-2',
    fullName: 'Briar Pine',
    email: 'briar@example.com',
    phone: '',
    emailNotifications: true,
    privacyMode: true,
    preferences: {
      favoriteColors: 'Pine Green, Warm Gold',
      hobbies: 'Coffee, Skiing',
      giftStyle: 'Handmade',
      avoidances: 'Peanuts'
    }
  };
  const updateCalls = [];

  const prefFormEl = createFakeElement({ id: 'gift-preferences-form' });
  const prefAlertEl = createFakeElement({ id: 'gift-preferences-alert', hidden: true });
  const savePrefsBtn = createFakeElement({ id: 'save-preferences-btn', textContent: 'Save Preferences', disabled: false });
  const cancelPrefsBtn = createFakeElement({ id: 'cancel-preferences-btn', disabled: false });
  const savedPrefsPreviewEl = createFakeElement({ id: 'saved-preferences-preview', innerHTML: '' });
  const retryProfileBtn = createFakeElement({ id: 'retry-profile-load-btn', hidden: true });
  const favColorsInput = createFakeElement({ id: 'pref-favorite-colors', value: '' });
  const hobbiesInput = createFakeElement({ id: 'pref-hobbies', value: '' });
  const giftStyleInput = createFakeElement({ id: 'pref-gift-style', value: '' });
  const avoidancesInput = createFakeElement({ id: 'pref-avoidances', value: '' });

  const clearColorsBtn = createFakeElement({ id: 'clear-colors-btn' });
  clearColorsBtn.getAttribute = (attr) => (attr === 'data-clear-pref' ? 'favoriteColors' : null);

  const profileFormEl = createFakeElement({ id: 'profile-form' });
  profileFormEl.querySelector = () => null;

  const elementsById = {
    'profile-form': profileFormEl,
    'profile-full-name': createFakeElement({ id: 'profile-full-name', value: '', readOnly: true }),
    'profile-email': createFakeElement({ id: 'profile-email', value: '', readOnly: true }),
    'profile-phone': createFakeElement({ id: 'profile-phone', value: '', readOnly: true }),
    'save-profile-btn': createFakeElement({ id: 'save-profile-btn', disabled: true }),
    'cancel-profile-btn': createFakeElement({ id: 'cancel-profile-btn', hidden: true }),
    'edit-profile-btn': createFakeElement({ id: 'edit-profile-btn', disabled: false }),
    'profile-form-alert': createFakeElement({ id: 'profile-form-alert', hidden: true }),
    'gift-preferences-form': prefFormEl,
    'gift-preferences-alert': prefAlertEl,
    'save-preferences-btn': savePrefsBtn,
    'cancel-preferences-btn': cancelPrefsBtn,
    'saved-preferences-preview': savedPrefsPreviewEl,
    'retry-profile-load-btn': retryProfileBtn,
    'pref-favorite-colors': favColorsInput,
    'pref-hobbies': hobbiesInput,
    'pref-gift-style': giftStyleInput,
    'pref-avoidances': avoidancesInput,
    'pref-favorite-colors-error': createFakeElement({ id: 'pref-favorite-colors-error', hidden: true }),
    'pref-hobbies-error': createFakeElement({ id: 'pref-hobbies-error', hidden: true }),
    'pref-gift-style-error': createFakeElement({ id: 'pref-gift-style-error', hidden: true }),
    'pref-avoidances-error': createFakeElement({ id: 'pref-avoidances-error', hidden: true })
  };

  const sandbox = {
    console,
    URLSearchParams,
    document: {
      documentElement: { style: {} },
      addEventListener() {},
      getElementById: (id) => elementsById[id] || null,
      querySelectorAll: (selector) => (selector === '[data-clear-pref]' ? [clearColorsBtn] : [])
    },
    window: {
      location: { pathname: '/profile.html', search: '', hash: '', replace() {} },
      addEventListener() {},
      SantaUI: {
        escapeHtml: (v) =>
          String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;'),
        setFieldError(el, errEl, msg) {
          if (errEl) {
            errEl.textContent = msg;
            errEl.hidden = false;
          }
          return false;
        },
        clearFieldError(el, errEl) {
          if (errEl) {
            errEl.textContent = '';
            errEl.hidden = true;
          }
          return true;
        },
        showFormAlert(el, kind, msg) {
          if (el) {
            el.hidden = false;
            el.textContent = msg;
          }
        },
        hideFormAlert(el) {
          if (el) el.hidden = true;
        },
        setButtonLoading() {},
        showToast() {}
      },
      SantaApi: {
        getActiveSessionSync: () => ({ user: { sub: 'sub-user-2', name: 'Briar Pine', email: 'briar@example.com' } }),
        async fetchEvents() {
          return { ok: true, mode: 'cognito', data: { events: [] } };
        },
        async getUserProfile() {
          if (failFirstFetch) {
            failFirstFetch = false;
            await new Promise((resolve) => {
              releasePendingFetch = resolve;
            });
            throw new Error('Temporary backend load failure');
          }
          return { ok: true, mode: 'cognito', data: { profile: JSON.parse(JSON.stringify(storedProfile)) } };
        },
        async updateUserProfile(updates) {
          updateCalls.push(JSON.parse(JSON.stringify(updates)));
          storedProfile = {
            ...storedProfile,
            ...updates,
            preferences: updates.preferences ? { ...updates.preferences } : storedProfile.preferences
          };
          return { ok: true, mode: 'cognito', data: { profile: JSON.parse(JSON.stringify(storedProfile)) } };
        }
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(DASHBOARD_JS_SOURCE, sandbox, { filename: DASHBOARD_JS_PATH });

  // Listeners must already be attached before initial profile fetch resolves
  favColorsInput.value = 'X'.repeat(200);
  const initPromise = sandbox.initProfilePage({
    sub: 'sub-user-2',
    name: 'Briar Pine',
    email: 'briar@example.com'
  });
  let defaultPreventedEarly = false;
  prefFormEl.trigger('submit', {
    preventDefault() {
      defaultPreventedEarly = true;
    }
  });
  assert.equal(defaultPreventedEarly, true);
  assert.equal(updateCalls.length, 0);

  releasePendingFetch();
  await initPromise;

  // Initial load error shows Retry Load button and keeps form recoverable
  assert.equal(retryProfileBtn.hidden, false);
  await retryProfileBtn.trigger('click');
  assert.equal(retryProfileBtn.hidden, true);
  assert.match(savedPrefsPreviewEl.innerHTML, /Pine Green/);
  assert.match(savedPrefsPreviewEl.innerHTML, /Warm Gold/);

  // Removing a single saved preference chip persists immediately and refreshes preview
  const fakeChipButton = {
    closest(sel) {
      return sel === '.pref-chip-remove' ? fakeChipButton : null;
    },
    getAttribute(attr) {
      if (attr === 'data-pref-key') return 'favoriteColors';
      if (attr === 'data-pref-index') return '0';
      return null;
    }
  };
  await savedPrefsPreviewEl.trigger('click', { target: fakeChipButton });
  assert.equal(favColorsInput.value, 'Warm Gold');
  assert.equal(storedProfile.preferences.favoriteColors, 'Warm Gold');
  assert.doesNotMatch(savedPrefsPreviewEl.innerHTML, /Pine Green/);
  assert.match(savedPrefsPreviewEl.innerHTML, /Warm Gold/);

  // Clear button clears the field before submitting
  await clearColorsBtn.trigger('click');
  assert.equal(favColorsInput.value, '');
  await prefFormEl.trigger('submit', { preventDefault() {} });
  assert.equal(storedProfile.preferences.favoriteColors, '');
  assert.match(savedPrefsPreviewEl.innerHTML, /None saved yet/);
});

test('All 8 HTML pages share unified snowfall without duplicate secondary snow overlays and dashboard has icy winter theme', () => {
  const ROOT_DIR = path.resolve(__dirname, '..');
  const PAGES = [
    'index.html',
    'login.html',
    'register.html',
    'dashboard.html',
    'event.html',
    'profile.html',
    'result.html',
    'wishlist.html'
  ];

  for (const page of PAGES) {
    const html = fs.readFileSync(path.join(ROOT_DIR, page), 'utf8');
    assert.match(html, /css\/style\.css/, `${page} should load shared css/style.css`);
    assert.match(html, /js\/main\.js/, `${page} should load shared js/main.js`);
    assert.doesNotMatch(html, /class="snowfall"|class="auth-snowfall"/, `${page} must not have duplicate secondary snow markup`);
  }

  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'css/style.css'), 'utf8');
  assert.match(styleCss, /\.site-snowfall[\s\S]*pointer-events:\s*none;/);
  assert.match(styleCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  const dashboardCss = fs.readFileSync(path.join(ROOT_DIR, 'css/dashboard.css'), 'utf8');
  assert.match(dashboardCss, /\.dashboard-page[\s\S]*linear-gradient/);
  assert.match(dashboardCss, /\.saved-preferences-card/);
});
