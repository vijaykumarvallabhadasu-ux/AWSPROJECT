# Secret Santa, Sorted — REST API Documentation

All endpoints are served via **Amazon API Gateway** backed by **AWS Lambda** (`backend/src/handlers/`).

## Authentication & Headers

Every endpoint requires a valid **Amazon Cognito JWT** passed in the `Authorization` header:

```http
Authorization: Bearer <COGNITO_JWT_TOKEN>
Content-Type: application/json
```

The backend extracts the caller's identity (`sub`, `email`, `name`) from API Gateway's verified JWT authorizer claims (never trusting user IDs supplied in request bodies or query strings for caller identity).

## Standard Error Format

```json
{
  "error": "ERROR_CODE",
  "message": "Human-readable description of what went wrong."
}
```

Common HTTP status codes:
- `200 OK` / `201 Created`: Request succeeded.
- `400 Bad Request`: Validation failure or malformed JSON.
- `401 Unauthorized`: Missing or invalid Cognito JWT token.
- `403 Forbidden`: Caller lacks organizer or participant permissions.
- `404 Not Found`: Event, participant, or assignment does not exist.
- `409 Conflict`: Duplicate join, event closed, or participant limit reached.
- `422 Unprocessable Entity`: No valid Secret Santa assignment exists under the current restrictions.
- `500 Internal Server Error`: Missing backend configuration or unexpected AWS error.

---

## Endpoints

### 1. `POST /events` — CreateEvent
Creates a new Secret Santa event and registers the authenticated caller as `HOST`.

- **Request Body:**
  ```json
  {
    "name": "Winter Office Exchange",
    "description": "Annual holiday gift swap in the main lounge.",
    "eventDate": "2026-12-22",
    "exchangeDate": "2026-12-22",
    "minBudget": 20,
    "maxBudget": 35,
    "maxParticipants": 16,
    "location": "Main Office Lounge"
  }
  ```
- **Response (`201 Created`):**
  ```json
  {
    "event": {
      "eventId": "evt-9f2b1c...",
      "name": "Winter Office Exchange",
      "description": "Annual holiday gift swap in the main lounge.",
      "eventDate": "2026-12-22",
      "exchangeDate": "2026-12-22",
      "minBudget": 20,
      "maxBudget": 35,
      "maxParticipants": 16,
      "location": "Main Office Lounge",
      "organizerId": "cognito-sub-123",
      "organizerName": "Alex Winter",
      "inviteCode": "A1B2C3D4",
      "status": "OPEN"
    }
  }
  ```

---

### 2. `GET /events` — GetEvents
Returns all active events hosted or joined by the authenticated caller. (Only organizers receive `inviteCode`.)

- **Response (`200 OK`):**
  ```json
  {
    "events": [
      {
        "eventId": "evt-9f2b1c...",
        "name": "Winter Office Exchange",
        "eventDate": "2026-12-22",
        "exchangeDate": "2026-12-22",
        "minBudget": 20,
        "maxBudget": 35,
        "role": "HOST",
        "status": "OPEN",
        "inviteCode": "A1B2C3D4"
      }
    ]
  }
  ```

---

### 3. `POST /events/join` — JoinEvent
Joins an open event using its invite code.

- **Request Body:**
  ```json
  {
    "inviteCode": "A1B2C3D4"
  }
  ```
- **Response (`200 OK`):**
  ```json
  {
    "event": {
      "eventId": "evt-9f2b1c...",
      "name": "Winter Office Exchange",
      "eventDate": "2026-12-22",
      "exchangeDate": "2026-12-22",
      "minBudget": 20,
      "maxBudget": 35,
      "role": "PARTICIPANT",
      "status": "OPEN"
    }
  }
  ```

---

### 4. `GET /events/{eventId}/participants` — GetParticipants
Returns the participant list for an event. Caller must be the organizer or an active participant.

- **Response (`200 OK`):**
  ```json
  {
    "eventId": "evt-9f2b1c...",
    "organizerId": "cognito-sub-123",
    "participants": [
      {
        "userId": "cognito-sub-123",
        "name": "Alex Winter",
        "role": "HOST",
        "status": "ACTIVE",
        "joinedAt": "2026-12-18T10:00:00.000Z"
      }
    ]
  }
  ```

---

### 5. `POST /wishlist` — SaveWishlist
Saves the authenticated participant's gift wishlist and optional preferences for an event.

- **Request Body:**
  ```json
  {
    "eventId": "evt-9f2b1c...",
    "items": [
      {
        "name": "Gooseneck Pour-Over Kettle",
        "description": "Matte black 0.9L kettle.",
        "category": "Home & Kitchen",
        "estimatedPrice": 32.5,
        "productLink": "https://example.com/kettle"
      }
    ],
    "preferences": {
      "favoriteColors": "Forest Green, Cream",
      "hobbies": "Coffee, reading",
      "giftStyle": "Practical",
      "avoidances": "No hazelnuts"
    }
  }
  ```
- **Response (`200 OK`):**
  ```json
  {
    "message": "Wishlist saved successfully.",
    "wishlist": {
      "eventId": "evt-9f2b1c...",
      "userId": "cognito-sub-123",
      "items": [ ... ],
      "preferences": { ... }
    }
  }
  ```

---

### 6. `GET /wishlist/{eventId}` — GetWishlist
Retrieves an authorized wishlist for `eventId`.
- Without `targetUserId` (or with `targetUserId === caller.sub`): returns the caller's own wishlist.
- With `?targetUserId=<recipientSub>`: permitted **only** if `<recipientSub>` is the caller's assigned recipient in `eventId`; otherwise returns `403 Forbidden`.

- **Response (`200 OK`):**
  ```json
  {
    "eventId": "evt-9f2b1c...",
    "userId": "cognito-sub-456",
    "items": [ ... ],
    "preferences": { ... }
  }
  ```

---

### 7. `POST /restrictions` — SaveRestrictions
**Organizer only (`403` otherwise).** Saves exclusion rules for participants who must not be matched. Supports directional rules or `mutual: true`.

- **Request Body:**
  ```json
  {
    "eventId": "evt-9f2b1c...",
    "restrictions": [
      {
        "giverId": "cognito-sub-123",
        "excludedRecipientId": "cognito-sub-456",
        "mutual": true
      }
    ]
  }
  ```
- **Response (`200 OK`):**
  ```json
  {
    "message": "Restrictions saved successfully.",
    "eventId": "evt-9f2b1c...",
    "restrictionCount": 2
  }
  ```

---

### 8. `POST /assignments/generate` — GenerateAssignments
**Organizer only (`403` otherwise).** Runs the Secret Santa matching algorithm across active participants while honoring all restrictions. Returns summary metadata only (never exposes pairings).

- **Request Body:**
  ```json
  {
    "eventId": "evt-9f2b1c..."
  }
  ```
- **Response (`200 OK`):**
  ```json
  {
    "message": "Secret Santa assignments generated successfully.",
    "eventId": "evt-9f2b1c...",
    "status": "ASSIGNED",
    "participantCount": 6,
    "generatedAt": "2026-12-18T12:00:00.000Z"
  }
  ```

---

### 9. `GET /assignments/me?eventId={eventId}` — GetMyAssignment
Returns **only** the authenticated participant's single assigned recipient, budget range, wishlist, and preferences.

- **Response (`200 OK`):**
  ```json
  {
    "eventId": "evt-9f2b1c...",
    "eventName": "Winter Office Exchange",
    "exchangeDate": "2026-12-22",
    "recipient": {
      "userId": "cognito-sub-456",
      "fullName": "Elena Green",
      "initials": "EG",
      "budgetRange": "$20 – $35",
      "wishlist": [ ... ],
      "preferences": { ... }
    }
  }
  ```

---

### 10. `POST /participants/dropout` — HandleParticipantDropout
**Organizer only (`403` otherwise).** Marks a participant as `DROPPED` and (when `regenerate !== false` and the event was already `ASSIGNED`) clears stale pairings and regenerates valid assignments for the remaining active participants.

- **Request Body:**
  ```json
  {
    "eventId": "evt-9f2b1c...",
    "participantId": "cognito-sub-789",
    "reason": "Unable to attend",
    "regenerate": true
  }
  ```
- **Response (`200 OK`):**
  ```json
  {
    "message": "Participant dropped and valid assignments regenerated.",
    "eventId": "evt-9f2b1c...",
    "droppedParticipantId": "cognito-sub-789",
    "activeParticipantCount": 5,
    "regenerated": true,
    "generatedAt": "2026-12-18T12:15:00.000Z"
  }
  ```
