# Secret Santa, Sorted — Frontend & AWS Integration Guide

A modern, Christmas-themed frontend for **Secret Santa, Sorted**, built with semantic HTML5, responsive CSS, and vanilla JavaScript, structured for seamless integration with **AWS Amplify**, **Amazon Cognito**, **AWS Lambda (via API Gateway)**, and **Amazon DynamoDB**.

---

## Folder Structure

```text
SecretSantaSorted/
  index.html        # Public landing page
  login.html        # User login page (Cognito-ready)
  register.html     # User registration page (Cognito-ready)
  dashboard.html    # Authenticated overview, stats, create/join event modals
  event.html        # Full 8-field Create Event & Event Details management page
  wishlist.html     # Personal wishlist CRUD & live estimated value total
  result.html       # Private Secret Santa assignment reveal (single-user scoped)
  profile.html      # User profile, joined events & account settings
  css/
    style.css       # Shared design tokens, buttons, forms, alerts, homepage styles
    auth.css        # Login & registration layout styles
    dashboard.css   # App shell, sidebar, modals, event, wishlist, result & profile styles
  js/
    main.js         # Shared UI utilities (SantaUI), mobile nav, toast, scroll reveal
    api.js          # Central AWS API & Cognito integration layer (window.SantaApi)
    auth.js         # Login/register validation & Cognito submission hooks
    dashboard.js    # Dashboard, Event Management, Assignment Reveal & Profile logic
    wishlist.js     # Wishlist CRUD, validation & DynamoDB-ready adapter
  assets/
    images/         # Static images & holiday media
  README.md         # Team integration documentation
```

---

## Configuration (`js/api.js`)

All AWS settings and endpoint paths live in `DEFAULT_API_CONFIG` inside `js/api.js` (and can be overridden at runtime via `window.SANTA_CONFIG` before `js/api.js` loads):

```javascript
window.SANTA_CONFIG = {
  apiBaseUrl: '<API_GATEWAY_BASE_URL>',
  cognito: {
    region: '<AWS_REGION>',
    userPoolId: '<COGNITO_USER_POOL_ID>',
    userPoolWebClientId: '<COGNITO_APP_CLIENT_ID>'
  },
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
```

While values remain `<PLACEHOLDER>` strings, `js/api.js` operates in **placeholder mode** (`{ ok: true, mode: 'placeholder', data: null }`) so all sample frontend interactions continue working without live AWS calls.

---

## Frontend Operations & Expected API Contracts

All API calls attach `Authorization: Bearer <CognitoJwtToken>` (fetched in-memory via `SantaApi.setAuthTokenProvider(...)`) and `Content-Type: application/json` for mutations. On errors (`4xx`/`5xx`), backend Lambdas should return JSON with `{ "message": "Human-readable error reason" }`.

### 1. Register User (`SantaApi.registerUser`)
- **Page:** `register.html` (`js/auth.js`)
- **Handled by:** Amazon Cognito (`signUp`)
- **Input:** `{ fullName, email, password }` (password is used only in memory and cleared immediately)
- **Expected Response:** `{ userSub: string, userConfirmed: boolean }`

### 2. Login User (`SantaApi.loginUser` / `SantaApi.signInUser`)
- **Page:** `login.html` (`js/auth.js`)
- **Handled by:** Amazon Cognito (`signIn`)
- **Input:** `{ email, password, rememberMe }`
- **Expected Response:** Authenticated Cognito session; provide the JWT via `SantaApi.setAuthTokenProvider(...)`.

### 3. Create Event (`SantaApi.createEvent`)
- **Pages:** `dashboard.html` (quick modal) & `event.html` (full 8-field form)
- **Method:** `POST` to `endpoints.createEvent`
- **Request Body:**
  ```json
  {
    "name": "Winter Office Exchange",
    "description": "Annual team gift swap in the main lounge.",
    "eventDate": "2026-12-22",
    "exchangeDate": "2026-12-22",
    "minBudget": 20,
    "maxBudget": 35,
    "maxParticipants": 16,
    "location": "Main Office Lounge & Zoom"
  }
  ```
- **Expected Response (`201`):**
  ```json
  {
    "id": "evt-101",
    "name": "Winter Office Exchange",
    "organizer": "Alex Winter",
    "inviteCode": "SANTA26",
    "status": "Open for Invites",
    "participants": ["Alex Winter"]
  }
  ```

### 4. Join Event (`SantaApi.joinEvent`)
- **Page:** `dashboard.html` (Join Event modal)
- **Method:** `POST` to `endpoints.joinEvent`
- **Request Body:** `{ "inviteCode": "SANTA26" }`
- **Expected Response (`200`):** Event summary `{ id, title, group, role: "Joined", status, date, budget, participants, hostName, drawStatus, notes }`

### 5. Fetch Events & Event Details (`SantaApi.fetchEvents`, `SantaApi.getEventDetails`)
- **Pages:** `dashboard.html`, `event.html`
- **Method:** `GET` to `endpoints.listEvents` / `endpoints.getEventDetails` (supports `{eventId}` or `:eventId` path parameter)
- **Expected Response (`200`):**
  - `fetchEvents`: Array of event objects for the authenticated user.
  - `getEventDetails`: Single full event object.

### 6. Add / Update / Delete Wishlist (`SantaApi.addWishlist`, `updateWishlistItem`, `deleteWishlistItem`)
- **Page:** `wishlist.html` (`js/wishlist.js`)
- **Methods:** `POST`, `PUT`, `DELETE`
- **Request Body (`POST`/`PUT`):**
  ```json
  {
    "name": "Gooseneck Pour-Over Kettle",
    "description": "Matte black 0.9L kettle.",
    "category": "Home & Kitchen",
    "estimatedPrice": 38.00,
    "productLink": "https://example.com/kettle"
  }
  ```
- **Expected Response (`200`/`201`):** Saved DynamoDB item `{ userId, giftId, name, description, category, estimatedPrice, productLink, createdAt, updatedAt }`

### 7. Fetch Wishlist (`SantaApi.fetchWishlist`)
- **Page:** `wishlist.html` (`js/wishlist.js`)
- **Method:** `GET` to `endpoints.getWishlist`
- **Expected Response (`200`):** Array of wishlist items belonging to the authenticated caller.

### 8. Fetch Secret Santa Assignment (`SantaApi.fetchSecretSantaAssignment`)
- **Page:** `result.html` (`js/dashboard.js`)
- **Method:** `GET` to `endpoints.getAssignment` (supports `{eventId}` / `:eventId`)
- **Security Rule:** Must return **only the authenticated participant's single match** derived from the verified Cognito JWT `sub` claim. Never return other participants' pairings.
- **Expected Response (`200`):**
  ```json
  {
    "eventId": "evt-1",
    "eventName": "Winter Office Exchange",
    "exchangeDate": "2026-12-22",
    "recipient": {
      "fullName": "Elena Green",
      "initials": "EG",
      "budgetRange": "$20 – $35",
      "wishlist": [
        { "name": "Ceramic Pour-Over Coffee Dripper", "category": "Home & Kitchen", "estimatedPrice": "$28", "notes": "Forest green preferred." }
      ],
      "preferences": {
        "favoriteColors": "Forest Green, Cream, Warm Gold",
        "hobbies": "Morning coffee rituals, mystery novels",
        "giftStyle": "Practical or cozy",
        "avoidances": "No scented candles"
      }
    }
  }
  ```

### 9. Get & Update User Profile (`SantaApi.getUserProfile`, `SantaApi.updateProfile`)
- **Page:** `profile.html` (`js/dashboard.js`)
- **Method:** `GET` / `PUT`
- **Request Body (`PUT`):** `{ "fullName": "Alex Winter", "email": "alex.winter@example.com", "phone": "+1 555 234 5678" }`
- **Expected Response (`200`):** `{ "sub": "...", "fullName": "Alex Winter", "email": "alex.winter@example.com", "phone": "..." }`

---

## Security & Privacy Rules
1. **No `localStorage` or `sessionStorage` for secrets:** Passwords, JWTs, and Secret Santa assignments are never written to browser storage.
2. **Clear DOM on hide:** Clicking **Hide Assignment** on `result.html` clears recipient fields from the DOM immediately.
3. **Server-side authorization:** Always derive the user identity (`sub`) from the Cognito JWT Authorizer in API Gateway/Lambda rather than trusting a `userId` passed from the client body or query string.

---

## Team Integration Guide

### Member 2 — Hosting & Authentication (AWS Amplify + Amazon Cognito)
1. **AWS Amplify Hosting:** Connect the repository to AWS Amplify and configure the build/root folder to `SecretSantaSorted`.
2. **Amazon Cognito User Pool:** Create a User Pool with email sign-in and standard attributes (`name`, `email`, optional `phone_number`).
3. **Connect Frontend:**
   - Populate `cognito` (`region`, `userPoolId`, `userPoolWebClientId`) in `js/api.js` (or via `window.SANTA_CONFIG`).
   - Implement `SantaApi.loginUser`, `SantaApi.registerUser`, `SantaApi.requestPasswordReset`, and `SantaApi.signOutUser` in `js/api.js` using the Cognito/Amplify Auth SDK.
   - Register the runtime token provider via `window.SantaApi.setAuthTokenProvider(async () => /* Cognito ID/Access JWT */)` so all API calls carry `Authorization: Bearer <token>`.

### Member 3 — Backend Business Logic & APIs (API Gateway + AWS Lambda)
1. **API Gateway:** Create an HTTP/REST API with a **Cognito JWT Authorizer** attached to all protected routes, and enable CORS for your Amplify domain (and `http://127.0.0.1:8080` for local testing).
2. **Wire Endpoints:** Provide the deployed `apiBaseUrl` and exact route paths for `API_CONFIG.endpoints` in `js/api.js`.
3. **Secret Santa Draw Lambda:** Implement a derangement matching algorithm (no self-assignments) and store pairings securely. For `getAssignment`, extract `event.requestContext.authorizer.jwt.claims.sub` and return **only** the caller's assigned recipient + that recipient's wishlist/preferences.

### Member 4 — Database Design (Amazon DynamoDB)
1. **Tables & Keys:**
   - **Events Table:** Partition key `eventId` (plus GSI on `inviteCode` for `joinEvent`).
   - **EventParticipants Table:** Partition key `eventId`, Sort key `userId` (stores joined status & assigned `recipientUserId`).
   - **Wishlists Table:** Partition key `userId`, Sort key `giftId` (matches `wishlist.js` item schema).
   - **Users/Profiles Table (if extending Cognito attributes):** Partition key `userId` (`sub`).
2. **Verify Field Names:** Ensure Lambda responses match the documented JSON contracts above so `dashboard.js` and `wishlist.js` render DynamoDB items with zero frontend changes.
