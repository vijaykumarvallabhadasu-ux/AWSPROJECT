# Secret Santa, Sorted — Backend Setup & Team Coordination Guide

This directory (`backend/`) contains the **Member 3** deliverables for **Secret Santa, Sorted**:
- 10 AWS Lambda handlers (`src/handlers/`)
- Amazon API Gateway HTTP API + Cognito Authorizer SAM blueprint (`template.yaml`)
- Randomized MRV Backtracking Secret Santa matcher (`src/algorithm/secretSantaMatcher.js`)
- Environment-driven AWS SDK v3 DynamoDB repository (`src/db/`)
- Unit & endpoint test suites (`tests/`)

---

## 1. Repository Inspection & Team Coordination Status

Before implementing, the repository was inspected (`SecretSantaSorted/` on `main` and `feature/lambda-api`). Neither Member 2's Cognito configuration nor Member 4's DynamoDB schema files are committed yet. Therefore, **no table names, index names, Cognito IDs, or API URLs are hardcoded**.

### Coordinate with Member 4 (DynamoDB Schema)
Confirm the deployed table names, primary keys, and GSIs, then supply them via environment variables (see `.env.example`):

| Logical Table | Env Variable | Expected Keys / Index |
|---|---|---|
| Events | `EVENTS_TABLE_NAME` | PK: `EVENTS_PK` (default `eventId`); GSI `EVENTS_INVITE_INDEX` on `inviteCode` |
| Participants | `PARTICIPANTS_TABLE_NAME` | PK: `PARTICIPANTS_PK` (`eventId`), SK: `PARTICIPANTS_SK` (`userId`); GSI `PARTICIPANTS_BY_USER_INDEX` on `userId` |
| Wishlists | `WISHLISTS_TABLE_NAME` | PK: `WISHLISTS_PK` (`eventUserKey` = `${eventId}#${userId}`), SK: `WISHLISTS_SK` (`giftId`) |
| Restrictions | `RESTRICTIONS_TABLE_NAME` | PK: `RESTRICTIONS_PK` (`eventId`), SK: `RESTRICTIONS_SK` (`restrictionId`) |
| Assignments | `ASSIGNMENTS_TABLE_NAME` | PK: `ASSIGNMENTS_PK` (`eventId`), SK: `ASSIGNMENTS_SK` (`giverId`) |

If Member 4 uses different key attribute names or a single-table schema, update `src/config/env.js` and `src/db/repositories.js` without changing any Lambda handler or algorithm code.

### Coordinate with Member 2 (Amazon Cognito + AWS Amplify)
- Confirm `COGNITO_USER_POOL_ID` and `COGNITO_APP_CLIENT_ID` for API Gateway's JWT Authorizer (`template.yaml`) and fallback verification (`src/auth/cognitoAuth.js`).
- Confirm the deployed **AWS Amplify** origin URL for `ALLOWED_ORIGIN` CORS headers.
- Provide the deployed `ApiBaseUrl` output from API Gateway to Member 1 for `SecretSantaSorted/js/api.js`.

---

## 2. Secret Santa Assignment Algorithm & Limitations

Implemented in `src/algorithm/secretSantaMatcher.js`:
1. Builds an allowed-recipient adjacency list for every active participant (automatically excluding self-assignment and all organizer-defined restrictions).
2. Runs fast $O(N^2)$ impossibility pre-checks (verifying every participant has $\ge 1$ valid outgoing edge and $\ge 1$ valid incoming edge).
3. Shuffles allowed candidates per giver (`Fisher-Yates`) and executes **Backtracking with Minimum Remaining Values (MRV)**, always assigning the constrained giver with the fewest remaining eligible recipients first.

**Limitations:**
- **Adversarial Dense Graphs:** While MRV solves typical holiday circles ($N \le 200$) in milliseconds, finding a Hamiltonian/perfect matching in an arbitrary directed graph is NP-complete in the worst case; `maxBacktracks` (default `100,000`) bounds execution time so Lambda never times out.
- **2-Cycles Allowed When Needed:** For $N \ge 2$, mutual swaps ($A \to B$ and $B \to A$) are permitted unless explicitly excluded via `SaveRestrictions` (for example, `N = 2` only has the mutual swap).
- **Dropout Regeneration:** Running `HandleParticipantDropout` with `regenerate: true` replaces all existing assignments for the remaining active participants.

---

## 3. Local Testing Instructions

No AWS credentials or deployed tables are required to run the test suite (Node.js `>= 20` built-in test runner):

```bash
cd backend
node --test tests/*.test.js
```

To install production AWS SDK dependencies before packaging for AWS Lambda:

```bash
cd backend
npm install
```

---

## 4. AWS Deployment Steps (SAM CLI or AWS Console)

1. Install dependencies in `backend/`:
   ```bash
   cd backend
   npm install --omit=dev
   ```
2. Package and deploy with **AWS SAM** (supplying Member 2 & Member 4's actual parameters):
   ```bash
   sam build
   sam deploy --guided
   ```
3. Or zip `backend/src/` + `backend/node_modules/` and upload each handler (`src/handlers/<name>.handler`) in the **AWS Lambda Console**, attach an IAM execution role with least-privilege DynamoDB permissions, configure the environment variables from `.env.example`, and wire routes in **Amazon API Gateway** with a **Cognito JWT Authorizer**.
4. Share the deployed `ApiBaseUrl` with Member 1 to populate `SecretSantaSorted/js/api.js`.
