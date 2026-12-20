'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');
const {
  ApiGatewayV2Client,
  CreateStageCommand,
  DeleteStageCommand,
  GetStageCommand,
  UpdateStageCommand
} = require('@aws-sdk/client-apigatewayv2');

let cachedClient = null;

function getDefaultClient() {
  if (!cachedClient) {
    cachedClient = new ApiGatewayV2Client({});
  }
  return cachedClient;
}

function getErrorStatusCode(err) {
  return (
    (err && err.$metadata && err.$metadata.httpStatusCode) ||
    (err && err.statusCode) ||
    0
  );
}

function isErrorNamed(err, names) {
  const errName = (err && (err.name || err.Code || err.code)) || '';
  return names.includes(errName);
}

function isNotFoundError(err) {
  return (
    isErrorNamed(err, ['NotFoundException', 'ResourceNotFoundException']) ||
    getErrorStatusCode(err) === 404
  );
}

function isConflictError(err) {
  return (
    isErrorNamed(err, ['ConflictException']) ||
    getErrorStatusCode(err) === 409
  );
}

function isRetryableError(err) {
  const status = getErrorStatusCode(err);
  if (status === 429 || (status >= 500 && status < 600)) {
    return true;
  }
  return isErrorNamed(err, [
    'TooManyRequestsException',
    'ThrottlingException',
    'ServiceUnavailableException',
    'LimitExceededException',
    'ECONNRESET',
    'ETIMEDOUT',
    'EAI_AGAIN'
  ]);
}

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendWithRetry(client, command, { maxAttempts = 3, retryDelayMs = 200 } = {}) {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await client.send(command);
    } catch (err) {
      if (attempt >= maxAttempts || !isRetryableError(err)) {
        throw err;
      }
      await sleep(retryDelayMs * Math.pow(2, attempt - 1));
    }
  }
}

function parseAutoDeploy(value) {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  throw new Error(`Invalid AutoDeploy value: ${String(value)}`);
}

function buildPhysicalId(apiId, stageName) {
  return `${apiId}/${stageName}`;
}

function parsePhysicalId(physicalId) {
  const raw = typeof physicalId === 'string' ? physicalId.trim() : '';
  if (!raw || !raw.includes('/')) return null;
  const slashIdx = raw.indexOf('/');
  const apiId = raw.slice(0, slashIdx).trim();
  const stageName = raw.slice(slashIdx + 1).trim();
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(apiId) || !stageName || stageName.includes('/')) {
    return null;
  }
  return { apiId, stageName };
}

function sendCfnResponse(event, context, status, { physicalResourceId, data, reason } = {}) {
  const responseUrl = event && event.ResponseURL;
  if (!responseUrl) {
    return Promise.resolve();
  }

  const fallbackPhysicalId =
    physicalResourceId ||
    (event && event.PhysicalResourceId) ||
    (context && context.logStreamName) ||
    'http-api-stage-failed';

  const body = JSON.stringify({
    Status: status,
    Reason:
      reason ||
      (context && context.logStreamName
        ? `See the details in CloudWatch Log Stream: ${context.logStreamName}`
        : status),
    PhysicalResourceId: fallbackPhysicalId,
    StackId: event.StackId,
    RequestId: event.RequestId,
    LogicalResourceId: event.LogicalResourceId,
    NoEcho: false,
    Data: data || {}
  });

  const parsedUrl = new URL(responseUrl);
  const transport = parsedUrl.protocol === 'http:' ? http : https;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === 'http:' ? 80 : 443),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'PUT',
        headers: {
          'content-type': '',
          'content-length': Buffer.byteLength(body)
        }
      },
      (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`CloudFormation ResponseURL returned HTTP ${res.statusCode}`));
          return;
        }
        resolve();
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function ensureTaglessStageCreated(client, apiId, stageName, autoDeploy, retryOpts) {
  let createdByUs = false;
  try {
    await sendWithRetry(
      client,
      new CreateStageCommand({
        ApiId: apiId,
        StageName: stageName,
        AutoDeploy: autoDeploy
      }),
      retryOpts
    );
    createdByUs = true;
    return { createdByUs };
  } catch (err) {
    if (!isConflictError(err)) {
      throw err;
    }
    const existing = await sendWithRetry(
      client,
      new GetStageCommand({ ApiId: apiId, StageName: stageName }),
      retryOpts
    );
    if (Boolean(existing && existing.AutoDeploy) !== autoDeploy) {
      await sendWithRetry(
        client,
        new UpdateStageCommand({
          ApiId: apiId,
          StageName: stageName,
          AutoDeploy: autoDeploy
        }),
        retryOpts
      );
    }
    return { createdByUs: false };
  }
}

async function safeDeleteStage(client, apiId, stageName, retryOpts) {
  if (!apiId || !stageName) return;
  try {
    await sendWithRetry(
      client,
      new DeleteStageCommand({
        ApiId: apiId,
        StageName: stageName
      }),
      retryOpts
    );
  } catch (err) {
    if (isNotFoundError(err)) {
      return;
    }
    throw err;
  }
}

/**
 * Creates a CloudFormation custom resource handler that manages an API Gateway v2
 * stage without setting any Tags property.
 *
 * @param {{ client?: any, sendResponse?: Function, retryDelayMs?: number, maxAttempts?: number }} [deps={}]
 */
function createHandler(deps = {}) {
  const getClient = () => deps.client || getDefaultClient();
  const respond = deps.sendResponse || sendCfnResponse;
  const retryOpts = {
    maxAttempts: deps.maxAttempts || 3,
    retryDelayMs: deps.retryDelayMs !== undefined ? deps.retryDelayMs : 200
  };

  return async (event, context = {}) => {
    const requestType = event && event.RequestType;
    const props = (event && event.ResourceProperties) || {};
    const oldProps = (event && event.OldResourceProperties) || {};
    const client = getClient();

    let responseSent = false;
    let deadlineTimer = null;

    const sendOnce = async (status, details) => {
      if (responseSent) return;
      responseSent = true;
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      try {
        await respond(event, context, status, details);
      } catch (err) {
        if (status === 'SUCCESS') {
          responseSent = false;
        }
        throw err;
      }
    };

    if (context && typeof context.getRemainingTimeInMillis === 'function') {
      const remaining = Number(context.getRemainingTimeInMillis());
      if (Number.isFinite(remaining) && remaining > 3000) {
        deadlineTimer = setTimeout(() => {
          sendOnce('FAILED', {
            physicalResourceId: (event && event.PhysicalResourceId) || 'http-api-stage-timeout',
            reason: 'Timed out before completing API Gateway stage operation.'
          }).catch(() => {});
        }, remaining - 2500);
        if (typeof deadlineTimer.unref === 'function') {
          deadlineTimer.unref();
        }
      }
    }

    let createdStageToCleanup = null;

    try {
      if (requestType === 'Create') {
        const apiId = String(props.ApiId || '').trim();
        const stageName = String(props.StageName || '$default').trim() || '$default';
        if (!apiId) {
          throw new Error('ResourceProperties.ApiId is required for Create.');
        }
        const autoDeploy = parseAutoDeploy(props.AutoDeploy);

        const result = await ensureTaglessStageCreated(
          client,
          apiId,
          stageName,
          autoDeploy,
          retryOpts
        );
        if (result.createdByUs) {
          createdStageToCleanup = { apiId, stageName };
        }

        const physicalId = buildPhysicalId(apiId, stageName);
        await sendOnce('SUCCESS', {
          physicalResourceId: physicalId,
          data: { ApiId: apiId, StageName: stageName }
        });
        createdStageToCleanup = null;
        return { Status: 'SUCCESS', PhysicalResourceId: physicalId };
      }

      if (requestType === 'Update') {
        const apiId = String(props.ApiId || '').trim();
        const stageName = String(props.StageName || '$default').trim() || '$default';
        if (!apiId) {
          throw new Error('ResourceProperties.ApiId is required for Update.');
        }
        const autoDeploy = parseAutoDeploy(props.AutoDeploy);

        const parsedOld = parsePhysicalId(event.PhysicalResourceId);
        const oldApiId = String(oldProps.ApiId || (parsedOld && parsedOld.apiId) || '').trim();
        const oldStageName = String(
          oldProps.StageName || (parsedOld && parsedOld.stageName) || '$default'
        ).trim();

        const targetPhysicalId = buildPhysicalId(apiId, stageName);

        if (oldApiId === apiId && oldStageName === stageName) {
          try {
            await sendWithRetry(
              client,
              new UpdateStageCommand({
                ApiId: apiId,
                StageName: stageName,
                AutoDeploy: autoDeploy
              }),
              retryOpts
            );
          } catch (err) {
            if (!isNotFoundError(err)) {
              throw err;
            }
            const created = await ensureTaglessStageCreated(
              client,
              apiId,
              stageName,
              autoDeploy,
              retryOpts
            );
            if (created.createdByUs) {
              createdStageToCleanup = { apiId, stageName };
            }
          }
        } else {
          const created = await ensureTaglessStageCreated(
            client,
            apiId,
            stageName,
            autoDeploy,
            retryOpts
          );
          if (created.createdByUs) {
            createdStageToCleanup = { apiId, stageName };
          }
        }

        await sendOnce('SUCCESS', {
          physicalResourceId: targetPhysicalId,
          data: { ApiId: apiId, StageName: stageName }
        });
        createdStageToCleanup = null;
        return { Status: 'SUCCESS', PhysicalResourceId: targetPhysicalId };
      }

      if (requestType === 'Delete') {
        const parsed = parsePhysicalId(event && event.PhysicalResourceId);
        if (!parsed) {
          const fallbackId = (event && event.PhysicalResourceId) || 'http-api-stage-not-created';
          await sendOnce('SUCCESS', {
            physicalResourceId: fallbackId,
            data: { Deleted: false }
          });
          return { Status: 'SUCCESS', PhysicalResourceId: fallbackId };
        }

        await safeDeleteStage(client, parsed.apiId, parsed.stageName, retryOpts);
        await sendOnce('SUCCESS', {
          physicalResourceId: event.PhysicalResourceId,
          data: { ApiId: parsed.apiId, StageName: parsed.stageName, Deleted: true }
        });
        return { Status: 'SUCCESS', PhysicalResourceId: event.PhysicalResourceId };
      }

      throw new Error(`Unsupported CloudFormation RequestType: ${String(requestType)}`);
    } catch (err) {
      if (createdStageToCleanup) {
        try {
          await safeDeleteStage(
            client,
            createdStageToCleanup.apiId,
            createdStageToCleanup.stageName,
            retryOpts
          );
        } catch (_cleanupErr) {
          // Best-effort cleanup; still notify CloudFormation of original failure.
        }
      }

      const failPhysicalId =
        (event && event.PhysicalResourceId) ||
        buildPhysicalId(
          String(props.ApiId || 'unknown-api').trim() || 'unknown-api',
          String(props.StageName || '$default').trim() || '$default'
        );

      await sendOnce('FAILED', {
        physicalResourceId: failPhysicalId,
        reason: (err && err.message) || 'Failed to manage HTTP API stage.'
      });

      return { Status: 'FAILED', PhysicalResourceId: failPhysicalId, Reason: err && err.message };
    } finally {
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
    }
  };
}

exports.buildPhysicalId = buildPhysicalId;
exports.createHandler = createHandler;
exports.handler = createHandler();
exports.parsePhysicalId = parsePhysicalId;
exports.sendCfnResponse = sendCfnResponse;
