# Secret Santa, Sorted — DynamoDB Setup & Member 3 Integration Guide

This guide explains how to configure, provision (when authorized), and integrate the `database/` module with Member 3's AWS Lambda backend (`backend/`).

---

## 1. Environment Variables & Configuration

Both `database/src/config/tables.js` and `backend/src/config/env.js` read the exact same environment variables:

| Environment Variable | Value |
|---|---|
| `AWS_REGION` | `eu-north-1` |
| `EVENTS_TABLE_NAME` | `SecretSantaEvents` |
| `EVENTS_PK` | `eventId` |
| `EVENTS_INVITE_INDEX` | `InviteCodeIndex` |
| `PARTICIPANTS_TABLE_NAME` | `SecretSantaParticipants` |
| `PARTICIPANTS_PK` | `eventId` |
| `PARTICIPANTS_SK` | `userId` |
| `PARTICIPANTS_BY_USER_INDEX` | `UserEventsIndex` |
| `WISHLISTS_TABLE_NAME` | `SecretSantaWishlists` |
| `WISHLISTS_PK` | `eventUserKey` |
| `WISHLISTS_SK` | `giftId` |
| `RESTRICTIONS_TABLE_NAME` | `SecretSantaRestrictions` |
| `RESTRICTIONS_PK` | `eventId` |
| `RESTRICTIONS_SK` | `restrictionId` |
| `ASSIGNMENTS_TABLE_NAME` | `SecretSantaAssignments` |
| `ASSIGNMENTS_PK` | `eventId` |
| `ASSIGNMENTS_SK` | `giverId` |

Copy `database/.env.example` to `.env` only for local/DynamoDB Local usage. In AWS Lambda, configure these values via SAM parameters / Lambda environment variables and **use IAM execution roles** (never embed AWS access keys).

---

## 2. Creating the Tables (Only When Authorized)

Table definitions are provided in `database/scripts/createTables.js` using `PAY_PER_REQUEST` billing mode and AWS SDK v3 (`@aws-sdk/client-dynamodb`).

To create the tables against an authorized AWS account or DynamoDB Local:

```bash
cd database
npm install
# Set AWS_REGION (and optional DYNAMODB_ENDPOINT=http://localhost:8000 for DynamoDB Local)
npm run create-tables
```

---

## 3. Integrating `database/` with Member 3's Lambda Handlers

`database/src/repositories/secretSantaRepository.js` exports `createDatabaseRepository`, which implements the exact 13-method interface expected by Member 3's `backend/src/handlers/*.js` (`createHandler({ repo })`):

- `createEvent(eventRecord)`
- `getEventById(eventId)`
- `getEventByInviteCode(inviteCode)`
- `updateEventStatus(eventId, status, extra)`
- `addParticipant(participantRecord)`
- `getParticipant(eventId, userId)`
- `listEventParticipants(eventId)`
- `listUserMemberships(userId)`
- `markParticipantDropped(eventId, userId, reason)`
- `saveWishlist(eventId, userId, items, preferences)`
- `getWishlist(eventId, userId)`
- `saveRestrictions(eventId, restrictions)`
- `listRestrictions(eventId)`
- `replaceAssignments(eventId, assignments)`
- `getAssignmentForGiver(eventId, giverId)`

Example usage inside a Lambda handler or repository wrapper:

```js
const { createDatabaseRepository } = require('../../database/src');
const repo = createDatabaseRepository();
```

---

## 4. Required SAM IAM Policy Updates (`backend/template.yaml`)

When Member 3 deploys `backend/template.yaml`, apply these two IAM updates so transactional safety and least-privilege assignment privacy are enforced in AWS:

### A. `JoinEventFunction` (Transactional Capacity Protection)
Currently `JoinEventFunction` only has `DynamoDBReadPolicy` on `EventsTableName`. Because transactional capacity protection atomically increments `participantCount` on `SecretSantaEvents` during `addParticipant`, grant `JoinEventFunction` read + update access on `EventsTableName`:

```yaml
  JoinEventFunction:
    Type: AWS::Serverless::Function
    Properties:
      Handler: src/handlers/joinEvent.handler
      Policies:
        - Statement:
            - Effect: Allow
              Action:
                - dynamodb:GetItem
                - dynamodb:Query
                - dynamodb:UpdateItem
              Resource:
                - !Sub 'arn:aws:dynamodb:${AWS::Region}:${AWS::AccountId}:table/${EventsTableName}'
                - !Sub 'arn:aws:dynamodb:${AWS::Region}:${AWS::AccountId}:table/${EventsTableName}/index/${EventsInviteIndexName}'
        - DynamoDBCrudPolicy:
            TableName: !Ref ParticipantsTableName
```

*(Similarly, `HandleParticipantDropoutFunction` already has `DynamoDBCrudPolicy` on `EventsTableName`, which covers decrementing `participantCount`.)*

### B. `GetMyAssignmentFunction` & `GetWishlistFunction` (Strict `GetItem`-Only Assignment Privacy)
Currently `GetMyAssignmentFunction` and `GetWishlistFunction` use `DynamoDBReadPolicy` on `AssignmentsTableName`, which allows `Query` and `Scan`. Restrict both to **`dynamodb:GetItem` only** on `AssignmentsTableName` while keeping `DynamoDBReadPolicy` on `WishlistsTableName` (which needs `Query` by `eventUserKey`):

```yaml
  GetMyAssignmentFunction:
    Type: AWS::Serverless::Function
    Properties:
      Handler: src/handlers/getMyAssignment.handler
      Policies:
        - DynamoDBReadPolicy:
            TableName: !Ref EventsTableName
        - DynamoDBReadPolicy:
            TableName: !Ref ParticipantsTableName
        - DynamoDBReadPolicy:
            TableName: !Ref WishlistsTableName
        - Statement:
            - Effect: Allow
              Action:
                - dynamodb:GetItem
              Resource:
                - !Sub 'arn:aws:dynamodb:${AWS::Region}:${AWS::AccountId}:table/${AssignmentsTableName}'

  GetWishlistFunction:
    Type: AWS::Serverless::Function
    Properties:
      Handler: src/handlers/getWishlist.handler
      Policies:
        - DynamoDBReadPolicy:
            TableName: !Ref EventsTableName
        - DynamoDBReadPolicy:
            TableName: !Ref ParticipantsTableName
        - DynamoDBReadPolicy:
            TableName: !Ref WishlistsTableName
        - Statement:
            - Effect: Allow
              Action:
                - dynamodb:GetItem
              Resource:
                - !Sub 'arn:aws:dynamodb:${AWS::Region}:${AWS::AccountId}:table/${AssignmentsTableName}'
```
