# Secret Santa, Sorted — Amazon DynamoDB Database Design (Member 4)

This document defines the Amazon DynamoDB schema for **Secret Santa, Sorted**, aligned 1:1 with Member 3's Lambda API (`backend/src/config/env.js` and `backend/src/db/repositories.js`) and Member 2's Amazon Cognito `sub` identity model.

---

## 1. Single-Table vs. Multi-Table Design Evaluation

**Chosen Architecture: Multi-Table Design (5 dedicated DynamoDB tables)**

| Criterion | Multi-Table (5 Tables) | Single-Table |
|---|---|---|
| **Alignment with Member 3 Lambdas** | Matches `backend/src/config/env.js` (`EVENTS_TABLE_NAME`, `PARTICIPANTS_TABLE_NAME`, `WISHLISTS_TABLE_NAME`, `RESTRICTIONS_TABLE_NAME`, `ASSIGNMENTS_TABLE_NAME`) directly | Requires refactoring all Member 3 handlers, SAM policies, and tests |
| **Least-Privilege IAM Security** | Allows `GetMyAssignmentFunction` to receive **only `dynamodb:GetItem`** on `SecretSantaAssignments` | Shares table ARN with public/event items, increasing blast radius if an IAM policy is too broad |
| **Zero Unnecessary Duplication** | Each entity has a single source of truth joined by `eventId` and Cognito `sub` (`userId`) | Often duplicates attributes across item collections |
| **Team Maintainability** | Clear primary keys, two targeted GSIs, and isolated scaling/metrics per entity | Complex overloaded `PK`/`SK` prefixes (`EVENT#`, `USER#`) |

---

## 2. Table Specifications

### Table 1: `SecretSantaEvents`
Stores core event configuration, organizer ownership (`organizerId`), status (`OPEN` | `ASSIGNED`), capacity tracking (`participantCount`), and sparse invite-code uniqueness locks.

- **Partition Key:** `eventId` (`S`)
- **Sort Key:** None
- **Global Secondary Index:** `InviteCodeIndex`
  - Partition Key: `inviteCode` (`S`)
  - Projection: `ALL`
  - *Sparse Index Behavior:* Uniqueness lock items use `eventId = "INVITE#<CODE>"` and omit `inviteCode`, so `InviteCodeIndex` contains only real event records.

| Attribute | Type | Notes |
|---|---|---|
| `eventId` | `S` | Primary Key (`evt-<uuid>`) or sentinel lock (`INVITE#<CODE>`) |
| `name` | `S` | Event display name |
| `description` | `S` | Event description / notes |
| `eventDate` | `S` | `YYYY-MM-DD` |
| `exchangeDate` | `S` | `YYYY-MM-DD` |
| `minBudget` | `N` | Minimum gift budget |
| `maxBudget` | `N` | Maximum gift budget |
| `maxParticipants` | `N` | Capacity cap enforced transactionally |
| `participantCount` | `N` | Active participant count updated atomically |
| `location` | `S` | Venue or virtual link |
| `organizerId` | `S` | Verified Cognito `sub` of host |
| `organizerName` | `S` | Host display name |
| `inviteCode` | `S` | Unique uppercase invite code (GSI key) |
| `status` | `S` | `'OPEN'` or `'ASSIGNED'` |
| `lastAssignedAt` | `S` | Optional ISO-8601 timestamp |
| `createdAt` | `S` | ISO-8601 timestamp |
| `updatedAt` | `S` | ISO-8601 timestamp |

**Example Record:**
```json
{
  "eventId": "evt-sample-office",
  "name": "Winter Office Exchange",
  "description": "Annual office Secret Santa swap with hot cocoa and festive treats.",
  "eventDate": "2026-12-22",
  "exchangeDate": "2026-12-22",
  "minBudget": 20,
  "maxBudget": 35,
  "maxParticipants": 16,
  "participantCount": 5,
  "location": "Main Office Lounge & Zoom",
  "organizerId": "sub-alex-001",
  "organizerName": "Alex Winter",
  "inviteCode": "OFFICE26",
  "status": "ASSIGNED",
  "createdAt": "2026-12-10T10:00:00.000Z",
  "updatedAt": "2026-12-18T12:00:00.000Z"
}
```

---

### Table 2: `SecretSantaParticipants`
Stores event membership for both the host (`role: 'HOST'`) and joined participants (`role: 'PARTICIPANT'`), enabling `getEvents` to list all hosted and joined events from a single GSI query.

- **Partition Key:** `eventId` (`S`)
- **Sort Key:** `userId` (`S` — Cognito `sub`)
- **Global Secondary Index:** `UserEventsIndex`
  - Partition Key: `userId` (`S`)
  - Sort Key: `eventId` (`S`)
  - Projection: `ALL`

| Attribute | Type | Notes |
|---|---|---|
| `eventId` | `S` | Partition Key |
| `userId` | `S` | Sort Key (Cognito `sub`) |
| `name` | `S` | Participant display name |
| `email` | `S` | Participant email |
| `role` | `S` | `'HOST'` or `'PARTICIPANT'` |
| `status` | `S` | `'ACTIVE'` or `'DROPPED'` |
| `joinedAt` | `S` | ISO-8601 timestamp |
| `droppedAt` | `S` | Optional ISO-8601 timestamp |
| `dropReason` | `S` | Optional reason |
| `updatedAt` | `S` | ISO-8601 timestamp |

**Example Record:**
```json
{
  "eventId": "evt-sample-office",
  "userId": "sub-elena-002",
  "name": "Elena Green",
  "email": "elena.green@example.com",
  "role": "PARTICIPANT",
  "status": "ACTIVE",
  "joinedAt": "2026-12-10T11:00:00.000Z",
  "updatedAt": "2026-12-10T11:00:00.000Z"
}
```

---

### Table 3: `SecretSantaWishlists`
Stores event-scoped gift items and participant gift preferences (`giftId = '__PREFERENCES__'`), matching Member 3's `saveWishlist`, `getWishlist`, and `getMyAssignment` handlers.

- **Partition Key:** `eventUserKey` (`S` — `"${eventId}#${userId}"`)
- **Sort Key:** `giftId` (`S` — gift ID or `'__PREFERENCES__'`)
- **Indexes:** None required

**Example Gift Record & Preferences Record:**
```json
[
  {
    "eventUserKey": "evt-sample-office#sub-elena-002",
    "giftId": "gift-201",
    "eventId": "evt-sample-office",
    "userId": "sub-elena-002",
    "name": "Ceramic Pour-Over Coffee Dripper",
    "description": "Forest green or cream ceramic finish preferred.",
    "category": "Home & Kitchen",
    "estimatedPrice": 28,
    "productLink": "https://example.com/dripper",
    "updatedAt": "2026-12-12T10:15:00.000Z"
  },
  {
    "eventUserKey": "evt-sample-office#sub-elena-002",
    "giftId": "__PREFERENCES__",
    "eventId": "evt-sample-office",
    "userId": "sub-elena-002",
    "preferences": {
      "favoriteColors": "Forest Green, Cream, Warm Gold",
      "hobbies": "Morning coffee rituals, mystery novels",
      "giftStyle": "Cozy & practical",
      "avoidances": "No scented candles or hazelnuts"
    },
    "updatedAt": "2026-12-12T10:15:00.000Z"
  }
]
```

---

### Table 4: `SecretSantaRestrictions`
Stores directional organizer exclusion rules (`giverId` cannot be matched to `excludedRecipientId`).

- **Partition Key:** `eventId` (`S`)
- **Sort Key:** `restrictionId` (`S` — `"${giverId}#${excludedRecipientId}"`)
- **Indexes:** None required

**Example Record:**
```json
{
  "eventId": "evt-sample-office",
  "restrictionId": "sub-alex-001#sub-elena-002",
  "eventId_ref": "evt-sample-office",
  "giverId": "sub-alex-001",
  "excludedRecipientId": "sub-elena-002",
  "createdAt": "2026-12-14T09:00:00.000Z"
}
```

---

### Table 5: `SecretSantaAssignments`
Stores private Secret Santa pairings. Participant queries only ever perform `GetItem` using `{ eventId, giverId }` derived from the verified Cognito JWT `sub`.

- **Partition Key:** `eventId` (`S`)
- **Sort Key:** `giverId` (`S`)
- **Indexes:** None required (dropout redraws in Member 3 use organizer-only `replaceAssignments`)

**Example Record:**
```json
{
  "eventId": "evt-sample-office",
  "giverId": "sub-alex-001",
  "recipientId": "sub-noah-003",
  "assignedAt": "2026-12-18T12:00:00.000Z"
}
```

---

## 3. Data Security, Conditional Writes & Transactions
- **Unique Invite Codes**: `createEvent` uses `TransactWriteCommand` with `attribute_not_exists(eventId)` on both the event item and `INVITE#<CODE>`.
- **Duplicate Join & Capacity Protection**: `addParticipant` uses `TransactWriteCommand` checking `attribute_not_exists(userId) OR #status = :dropped` on `SecretSantaParticipants` (allowing `DROPPED` users to rejoin without duplicate active rows) while enforcing `attribute_exists(eventId) AND #status = :open AND participantCount < maxParticipants` and incrementing `participantCount` on `SecretSantaEvents`.
- **Dropout Consistency**: `markParticipantDropped` atomically sets `status = 'DROPPED'` (with `#status <> :dropped`) and decrements `participantCount`.
- **Assignment Validation & Isolation**: `replaceAssignments` validates zero self-assignments, unique givers/recipients, and zero restriction violations before executing atomic `TransactWriteCommand` replacement; `getAssignmentForGiver` performs strictly a single-item `GetCommand`.
