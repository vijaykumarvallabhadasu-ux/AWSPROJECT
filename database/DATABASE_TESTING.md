# Secret Santa, Sorted — Database Testing Report (Member 4)

> **Environment Scope Note:** All tests below were executed locally against the in-memory mock DynamoDB simulator (`database/src/clients/mockDynamoClient.js`) and Member 3's Lambda handlers. **No live AWS DynamoDB tables were created or queried.**

---

## 1. Sample Dataset (`database/data/sampleRecords.json`)

The sample dataset models:
- **2 Secret Santa events**: `Winter Office Exchange` (`OFFICE26`, `ASSIGNED`) and `North Pole Family Swap` (`FAMILY26`, `OPEN`), plus their sparse `INVITE#<code>` uniqueness locks.
- **6 distinct participants** (`sub-alex-001` through `sub-clara-006`, including `HOST`, `PARTICIPANT`, `ACTIVE`, and `DROPPED` states) across 9 membership records.
- **Multiple event-scoped wishlists** (`eventUserKey` + `giftId`) including `__PREFERENCES__` records.
- **Organizer restrictions** (`sub-alex-001` ↔ `sub-elena-002`).
- **5 generated Secret Santa assignments** (`eventId` + `giverId`, `recipientId`).

---

## 2. Automated Tests Covered (`database/tests/database.test.js`)

1. **Schema & Sample Data Alignment**: Verifies all 5 table definitions (`buildTableDefinitions`) and `sampleRecords.json` match Member 3's exact keys and attribute names.
2. **Create Event, Invite Code Uniqueness, Capacity & `DROPPED` Rejoin**:
   - Creates event + `HOST` participant (`participantCount` increments `0 → 1`).
   - Rejects duplicate `inviteCode` via `INVITE#<code>` conditional transaction (`DuplicateInviteCodeError`, `409`).
   - Rejects duplicate active participant (`AlreadyJoinedError`, `409`).
   - Rejects joins once `participantCount === maxParticipants` (`EventCapacityOrStatusError`, `409`).
   - Lists both `HOST` and `PARTICIPANT` events via `UserEventsIndex`.
   - Marks a participant `DROPPED` (`participantCount` decrements) and verifies they can rejoin cleanly without creating duplicate active records.
3. **Wishlists, Restrictions, Assignment Validation & `GetItem`-Only Security**:
   - Saves & retrieves event-scoped wishlists and `__PREFERENCES__`.
   - Rejects self-restrictions and deduplicates restriction pairs.
   - Rejects self-assignments and restriction-violating assignments in `replaceAssignments`.
   - Inspects `mockDynamoClient.getCommandLog()` to verify `getAssignmentForGiver` executes **only `Get`** on `SecretSantaAssignments` (zero `Query` or `Scan`).
4. **End-to-End Integration with Member 3's Actual Lambda Handlers**:
   - Runs `createEvent`, `joinEvent`, `getEvents`, `getParticipants`, `saveWishlist`, `getWishlist`, `saveRestrictions`, `generateAssignments`, `getMyAssignment`, and `handleParticipantDropout` directly against `createDatabaseRepository` + `createMockDynamoClient`.

---

## 3. Running Tests Locally

```bash
# Database module tests (local mock DynamoDB)
cd database
npm test

# Member 3 backend tests
cd ../backend
npm test
```
