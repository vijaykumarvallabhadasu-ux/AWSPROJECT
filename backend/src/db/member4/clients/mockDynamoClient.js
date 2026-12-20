'use strict';

const { getTableConfig } = require('../config/tables');

class MockCommand {
  constructor(type, input) {
    this.type = type;
    this.input = input || {};
  }
}

class GetCommand extends MockCommand {
  constructor(input) {
    super('Get', input);
  }
}
class PutCommand extends MockCommand {
  constructor(input) {
    super('Put', input);
  }
}
class UpdateCommand extends MockCommand {
  constructor(input) {
    super('Update', input);
  }
}
class DeleteCommand extends MockCommand {
  constructor(input) {
    super('Delete', input);
  }
}
class QueryCommand extends MockCommand {
  constructor(input) {
    super('Query', input);
  }
}
class BatchWriteCommand extends MockCommand {
  constructor(input) {
    super('BatchWrite', input);
  }
}
class TransactWriteCommand extends MockCommand {
  constructor(input) {
    super('TransactWrite', input);
  }
}

const MOCK_SDK_COMMANDS = {
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  QueryCommand,
  BatchWriteCommand,
  TransactWriteCommand
};

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeDynamoError(name, message, extra = {}) {
  const err = new Error(message);
  err.name = name;
  err.code = name;
  Object.assign(err, extra);
  return err;
}

function resolveName(token, names = {}) {
  const trimmed = token.trim();
  return names[trimmed] !== undefined ? names[trimmed] : trimmed;
}

function resolveOperand(token, item, names = {}, values = {}) {
  const trimmed = token.trim();
  if (values[trimmed] !== undefined) {
    return values[trimmed];
  }
  const attr = resolveName(trimmed, names);
  return item ? item[attr] : undefined;
}

/**
 * Evaluates DynamoDB ConditionExpression subsets (AND, OR, parentheses,
 * attribute_exists, attribute_not_exists, =, <>, <, <=, >, >=).
 */
function evaluateCondition(expr, item, names = {}, values = {}) {
  if (!expr || !String(expr).trim()) return true;
  const s = String(expr).trim();

  // Strip redundant outer parentheses when balanced
  if (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') depth -= 1;
      if (depth === 0 && i < s.length - 1) {
        wrapsWhole = false;
        break;
      }
    }
    if (wrapsWhole) {
      return evaluateCondition(s.slice(1, -1), item, names, values);
    }
  }

  // Split top-level OR first (lower precedence than AND)
  const orParts = splitTopLevelKeyword(s, 'OR');
  if (orParts.length > 1) {
    return orParts.some((part) => evaluateCondition(part, item, names, values));
  }

  // Split top-level AND
  const andParts = splitTopLevelKeyword(s, 'AND');
  if (andParts.length > 1) {
    return andParts.every((part) => evaluateCondition(part, item, names, values));
  }

  const fnMatch = s.match(/^(attribute_exists|attribute_not_exists)\(([^)]+)\)$/i);
  if (fnMatch) {
    const fn = fnMatch[1].toLowerCase();
    const attr = resolveName(fnMatch[2], names);
    const exists = Boolean(item && Object.prototype.hasOwnProperty.call(item, attr) && item[attr] !== undefined);
    return fn === 'attribute_exists' ? exists : !exists;
  }

  const cmpMatch = s.match(/^(.+?)\s*(<>|<=|>=|=|<|>)\s*(.+)$/);
  if (cmpMatch) {
    const left = resolveOperand(cmpMatch[1], item, names, values);
    const op = cmpMatch[2];
    const right = resolveOperand(cmpMatch[3], item, names, values);

    switch (op) {
      case '=':
        return left === right;
      case '<>':
        return left !== right;
      case '<':
        return left !== undefined && right !== undefined && left < right;
      case '<=':
        return left !== undefined && right !== undefined && left <= right;
      case '>':
        return left !== undefined && right !== undefined && left > right;
      case '>=':
        return left !== undefined && right !== undefined && left >= right;
      default:
        return false;
    }
  }

  throw new Error(`Unsupported ConditionExpression in mockDynamoClient: "${expr}"`);
}

function splitTopLevelKeyword(expr, keyword) {
  const parts = [];
  let depth = 0;
  let lastIdx = 0;
  const regex = new RegExp(`\\b${keyword}\\b`, 'gi');

  // Walk character by character tracking parentheses depth
  for (let i = 0; i < expr.length; i += 1) {
    if (expr[i] === '(') depth += 1;
    else if (expr[i] === ')') depth -= 1;
    else if (depth === 0) {
      regex.lastIndex = i;
      const m = regex.exec(expr);
      if (m && m.index === i) {
        parts.push(expr.slice(lastIdx, i).trim());
        lastIdx = i + m[0].length;
        i = lastIdx - 1;
      }
    }
  }

  if (lastIdx > 0) {
    parts.push(expr.slice(lastIdx).trim());
    return parts.filter(Boolean);
  }
  return [expr];
}

/**
 * Applies DynamoDB UpdateExpression (SET clauses with direct values and +/- arithmetic
 * including if_not_exists).
 */
function applyUpdateExpression(existingItem, keyObj, updateExpr, names = {}, values = {}) {
  const item = existingItem ? clone(existingItem) : clone(keyObj);
  if (!updateExpr) return item;

  const setMatch = String(updateExpr).trim().match(/^SET\s+(.+)$/i);
  if (!setMatch) {
    throw new Error(`Unsupported UpdateExpression in mockDynamoClient: "${updateExpr}"`);
  }

  // Split comma-separated assignments outside parentheses
  const clauses = [];
  let depth = 0;
  let start = 0;
  const body = setMatch[1];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '(') depth += 1;
    else if (body[i] === ')') depth -= 1;
    else if (body[i] === ',' && depth === 0) {
      clauses.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  clauses.push(body.slice(start).trim());

  for (const clause of clauses) {
    const eqIdx = clause.indexOf('=');
    if (eqIdx === -1) continue;
    const targetAttr = resolveName(clause.slice(0, eqIdx), names);
    const rhs = clause.slice(eqIdx + 1).trim();

    const arithMatch = rhs.match(
      /^(if_not_exists\(([^,]+),\s*([^)]+)\)|[^\s+-]+)\s*([+-])\s*([^\s]+)$/i
    );
    if (arithMatch) {
      let baseVal;
      if (arithMatch[2] !== undefined) {
        const attr = resolveName(arithMatch[2], names);
        baseVal =
          item[attr] !== undefined
            ? item[attr]
            : resolveOperand(arithMatch[3], item, names, values);
      } else {
        baseVal = resolveOperand(arithMatch[1], item, names, values);
      }
      const delta = resolveOperand(arithMatch[5], item, names, values);
      item[targetAttr] = arithMatch[4] === '+' ? Number(baseVal || 0) + Number(delta || 0) : Number(baseVal || 0) - Number(delta || 0);
      continue;
    }

    const ifNotExistsMatch = rhs.match(/^if_not_exists\(([^,]+),\s*([^)]+)\)$/i);
    if (ifNotExistsMatch) {
      const attr = resolveName(ifNotExistsMatch[1], names);
      item[targetAttr] =
        item[attr] !== undefined
          ? item[attr]
          : resolveOperand(ifNotExistsMatch[2], item, names, values);
      continue;
    }

    item[targetAttr] = clone(resolveOperand(rhs, item, names, values));
  }

  return item;
}

/**
 * Creates a local in-memory DynamoDB DocumentClient simulator supporting
 * Member 3/4 table schemas, GSIs, conditional writes, and atomic TransactWrite.
 */
function createMockDynamoClient(customConfig = null) {
  const cfg = customConfig || getTableConfig();
  const { tables, keys } = cfg;

  const tableSchemas = {
    [tables.events]: {
      pk: keys.eventsPk,
      sk: null,
      gsis: {
        [keys.eventsInviteIndex]: { pk: 'inviteCode', sk: null }
      }
    },
    [tables.participants]: {
      pk: keys.participantsPk,
      sk: keys.participantsSk,
      gsis: {
        [keys.participantsByUserIndex]: { pk: keys.participantsSk, sk: keys.participantsPk }
      }
    },
    [tables.wishlists]: {
      pk: keys.wishlistsPk,
      sk: keys.wishlistsSk,
      gsis: {}
    },
    [tables.restrictions]: {
      pk: keys.restrictionsPk,
      sk: keys.restrictionsSk,
      gsis: {}
    },
    [tables.assignments]: {
      pk: keys.assignmentsPk,
      sk: keys.assignmentsSk,
      gsis: {}
    },
    [tables.profiles]: {
      pk: keys.profilesPk,
      sk: null,
      gsis: {}
    }
  };

  let store = new Map();
  for (const tableName of Object.keys(tableSchemas)) {
    store.set(tableName, new Map());
  }

  const commandLog = [];
  const batchUnprocessedQueue = [];

  function getTableMap(tableName, targetStore = store) {
    if (!targetStore.has(tableName)) {
      throw makeDynamoError('ResourceNotFoundException', `Table not found: ${tableName}`);
    }
    return targetStore.get(tableName);
  }

  function makeCompositeKey(tableName, keyOrItem) {
    const schema = tableSchemas[tableName];
    if (!schema) {
      throw makeDynamoError('ResourceNotFoundException', `Unknown table: ${tableName}`);
    }
    const pkVal = keyOrItem[schema.pk];
    if (pkVal === undefined || pkVal === null) {
      throw makeDynamoError('ValidationException', `Missing partition key ${schema.pk} for ${tableName}`);
    }
    if (!schema.sk) return String(pkVal);
    const skVal = keyOrItem[schema.sk];
    if (skVal === undefined || skVal === null) {
      throw makeDynamoError('ValidationException', `Missing sort key ${schema.sk} for ${tableName}`);
    }
    return `${String(pkVal)}::${String(skVal)}`;
  }

  function executeSingleWrite(opType, params, targetStore) {
    const tableMap = getTableMap(params.TableName, targetStore);

    if (opType === 'Put') {
      const compositeKey = makeCompositeKey(params.TableName, params.Item);
      const existing = tableMap.get(compositeKey);
      if (
        params.ConditionExpression &&
        !evaluateCondition(
          params.ConditionExpression,
          existing,
          params.ExpressionAttributeNames,
          params.ExpressionAttributeValues
        )
      ) {
        throw makeDynamoError('ConditionalCheckFailedException', 'The conditional request failed.');
      }
      tableMap.set(compositeKey, clone(params.Item));
      return {};
    }

    if (opType === 'Update') {
      const compositeKey = makeCompositeKey(params.TableName, params.Key);
      const existing = tableMap.get(compositeKey);
      if (
        params.ConditionExpression &&
        !evaluateCondition(
          params.ConditionExpression,
          existing,
          params.ExpressionAttributeNames,
          params.ExpressionAttributeValues
        )
      ) {
        throw makeDynamoError('ConditionalCheckFailedException', 'The conditional request failed.');
      }
      const updated = applyUpdateExpression(
        existing,
        params.Key,
        params.UpdateExpression,
        params.ExpressionAttributeNames,
        params.ExpressionAttributeValues
      );
      tableMap.set(compositeKey, updated);
      return params.ReturnValues === 'ALL_NEW' ? { Attributes: clone(updated) } : {};
    }

    if (opType === 'Delete') {
      const compositeKey = makeCompositeKey(params.TableName, params.Key);
      const existing = tableMap.get(compositeKey);
      if (
        params.ConditionExpression &&
        !evaluateCondition(
          params.ConditionExpression,
          existing,
          params.ExpressionAttributeNames,
          params.ExpressionAttributeValues
        )
      ) {
        throw makeDynamoError('ConditionalCheckFailedException', 'The conditional request failed.');
      }
      tableMap.delete(compositeKey);
      return {};
    }

    if (opType === 'ConditionCheck') {
      const compositeKey = makeCompositeKey(params.TableName, params.Key);
      const existing = tableMap.get(compositeKey);
      if (
        !evaluateCondition(
          params.ConditionExpression,
          existing,
          params.ExpressionAttributeNames,
          params.ExpressionAttributeValues
        )
      ) {
        throw makeDynamoError('ConditionalCheckFailedException', 'The conditional request failed.');
      }
      return {};
    }

    throw new Error(`Unsupported write operation: ${opType}`);
  }

  return {
    getCommandLog() {
      return [...commandLog];
    },

    clearCommandLog() {
      commandLog.length = 0;
    },

    dumpTable(tableName) {
      return [...getTableMap(tableName).values()].map(clone);
    },

    /**
     * Queues simulated BatchWrite UnprocessedItems behavior for upcoming BatchWrite calls.
     * Each entry may be a number (trailing request count per table), 'all', or a function
     * `(tableName, requests) => number|'all'|0` without altering default test behavior.
     * @param {Array<number|'all'|Function>|number|'all'|Function} behaviors
     */
    queueBatchUnprocessedBehavior(behaviors) {
      const list = Array.isArray(behaviors) ? behaviors : [behaviors];
      batchUnprocessedQueue.push(...list);
    },

    clearBatchUnprocessedBehavior() {
      batchUnprocessedQueue.length = 0;
    },

    async send(command) {
      const type = command.type || command.constructor?.name?.replace(/Command$/, '');
      const input = command.input || {};
      commandLog.push({ type, TableName: input.TableName, IndexName: input.IndexName });

      if (type === 'Get') {
        const tableMap = getTableMap(input.TableName);
        const compositeKey = makeCompositeKey(input.TableName, input.Key);
        const found = tableMap.get(compositeKey);
        return found ? { Item: clone(found) } : {};
      }

      if (type === 'Put' || type === 'Update' || type === 'Delete') {
        return executeSingleWrite(type, input, store);
      }

      if (type === 'Query') {
        const tableMap = getTableMap(input.TableName);
        const schema = tableSchemas[input.TableName];
        let keyField = schema.pk;
        if (input.IndexName) {
          const gsi = schema.gsis[input.IndexName];
          if (!gsi) {
            throw makeDynamoError(
              'ValidationException',
              `Index ${input.IndexName} does not exist on ${input.TableName}`
            );
          }
          keyField = gsi.pk;
        }

        const eqMatch = String(input.KeyConditionExpression || '').match(
          /^([#a-zA-Z0-9_]+)\s*=\s*(:[a-zA-Z0-9_]+)$/
        );
        if (!eqMatch) {
          throw new Error(`Unsupported KeyConditionExpression: "${input.KeyConditionExpression}"`);
        }

        const queryAttr = resolveName(eqMatch[1], input.ExpressionAttributeNames);
        const queryVal = (input.ExpressionAttributeValues || {})[eqMatch[2]];

        if (queryAttr !== keyField) {
          throw makeDynamoError(
            'ValidationException',
            `Query key ${queryAttr} does not match expected key ${keyField}`
          );
        }

        let items = [];
        for (const row of tableMap.values()) {
          // Sparse index behavior: items missing the GSI key are excluded
          if (row[queryAttr] !== undefined && row[queryAttr] === queryVal) {
            items.push(clone(row));
          }
        }

        if (input.Limit && items.length > input.Limit) {
          items = items.slice(0, input.Limit);
        }
        return { Items: items, Count: items.length };
      }

      if (type === 'BatchWrite') {
        const requestItems = input.RequestItems || {};
        let totalBatchOps = 0;
        for (const [tableName, requests] of Object.entries(requestItems)) {
          totalBatchOps += requests.length;
          if (totalBatchOps > 25) {
            throw makeDynamoError('ValidationException', 'BatchWrite supports at most 25 items.');
          }
          const seenKeys = new Set();
          for (const req of requests) {
            const keySource = req.PutRequest ? req.PutRequest.Item : req.DeleteRequest?.Key;
            const cKey = makeCompositeKey(tableName, keySource);
            if (seenKeys.has(cKey)) {
              throw makeDynamoError(
                'ValidationException',
                'Provided list of item keys contains duplicates'
              );
            }
            seenKeys.add(cKey);
          }
        }

        const rule = batchUnprocessedQueue.length > 0 ? batchUnprocessedQueue.shift() : null;
        const unprocessedItems = {};

        for (const [tableName, requests] of Object.entries(requestItems)) {
          let splitIdx = requests.length;
          if (rule === 'all') {
            splitIdx = 0;
          } else if (typeof rule === 'number' && rule > 0) {
            splitIdx = Math.max(0, requests.length - Math.floor(rule));
          } else if (typeof rule === 'function') {
            const res = rule(tableName, requests);
            if (res === 'all') {
              splitIdx = 0;
            } else if (typeof res === 'number' && res > 0) {
              splitIdx = Math.max(0, requests.length - Math.floor(res));
            }
          }

          const toProcess = requests.slice(0, splitIdx);
          const remaining = requests.slice(splitIdx);

          for (const req of toProcess) {
            if (req.PutRequest) {
              executeSingleWrite('Put', { TableName: tableName, Item: req.PutRequest.Item }, store);
            } else if (req.DeleteRequest) {
              executeSingleWrite('Delete', { TableName: tableName, Key: req.DeleteRequest.Key }, store);
            }
          }

          if (remaining.length > 0) {
            unprocessedItems[tableName] = clone(remaining);
          }
        }

        return { UnprocessedItems: unprocessedItems };
      }

      if (type === 'TransactWrite') {
        const transactItems = input.TransactItems || [];
        if (transactItems.length > 100) {
          throw makeDynamoError('ValidationException', 'TransactWrite supports at most 100 items.');
        }

        const seenTxKeys = new Set();
        for (const entry of transactItems) {
          const op = entry.Put || entry.Update || entry.Delete || entry.ConditionCheck;
          if (op) {
            const cKey = `${op.TableName}::${makeCompositeKey(op.TableName, op.Item || op.Key)}`;
            if (seenTxKeys.has(cKey)) {
              throw makeDynamoError(
                'ValidationException',
                'Transaction request cannot include multiple operations on one item'
              );
            }
            seenTxKeys.add(cKey);
          }
        }

        // Snapshot entire store so any cancellation rolls back atomically
        const staging = new Map();
        for (const [tName, tMap] of store.entries()) {
          const copied = new Map();
          for (const [k, v] of tMap.entries()) {
            copied.set(k, clone(v));
          }
          staging.set(tName, copied);
        }

        const cancellationReasons = [];
        let hasFailure = false;

        for (const entry of transactItems) {
          try {
            if (entry.Put) executeSingleWrite('Put', entry.Put, staging);
            else if (entry.Update) executeSingleWrite('Update', entry.Update, staging);
            else if (entry.Delete) executeSingleWrite('Delete', entry.Delete, staging);
            else if (entry.ConditionCheck) executeSingleWrite('ConditionCheck', entry.ConditionCheck, staging);
            cancellationReasons.push({ Code: 'None' });
          } catch (err) {
            hasFailure = true;
            cancellationReasons.push({
              Code: err.name === 'ConditionalCheckFailedException' ? 'ConditionalCheckFailed' : err.name,
              Message: err.message
            });
          }
        }

        if (hasFailure) {
          throw makeDynamoError(
            'TransactionCanceledException',
            `Transaction cancelled, please refer cancellation reasons for specific reasons [${cancellationReasons.map((r) => r.Code).join(', ')}]`,
            { CancellationReasons: cancellationReasons }
          );
        }

        store = staging;
        return {};
      }

      throw new Error(`Unsupported command in mockDynamoClient: ${type}`);
    }
  };
}

module.exports = {
  MOCK_SDK_COMMANDS,
  createMockDynamoClient,
  evaluateCondition
};
