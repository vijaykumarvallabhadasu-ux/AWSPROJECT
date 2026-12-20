'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  CreateStageCommand,
  DeleteStageCommand,
  GetStageCommand,
  UpdateStageCommand
} = require('@aws-sdk/client-apigatewayv2');
const {
  createHandler,
  parsePhysicalId,
  sendCfnResponse
} = require('../src/handlers/httpApiStageCustomResource');

function makeEvent(overrides = {}) {
  return {
    RequestType: 'Create',
    ResponseURL: 'https://cloudformation.example.test/callback',
    StackId: 'arn:aws:cloudformation:eu-north-1:157403032495:stack/SecretSantaSortedApi/abc',
    RequestId: 'req-123',
    LogicalResourceId: 'SecretSantaHttpApiDefaultStage',
    ResourceProperties: {
      ApiId: 'api123xyz',
      StageName: '$default',
      AutoDeploy: true
    },
    ...overrides
  };
}

test('Custom::HttpApiStage Create creates tagless $default stage with AutoDeploy=true and sends SUCCESS', async () => {
  const sentCommands = [];
  const cfnResponses = [];

  const handler = createHandler({
    retryDelayMs: 0,
    client: {
      async send(cmd) {
        sentCommands.push(cmd);
        return { StageName: '$default', AutoDeploy: true };
      }
    },
    async sendResponse(event, _context, status, details) {
      cfnResponses.push({ event, status, details });
    }
  });

  const res = await handler(makeEvent({ RequestType: 'Create' }));
  assert.equal(res.Status, 'SUCCESS');
  assert.equal(res.PhysicalResourceId, 'api123xyz/$default');
  assert.equal(sentCommands.length, 1);
  assert.ok(sentCommands[0] instanceof CreateStageCommand);
  assert.deepEqual(sentCommands[0].input, {
    ApiId: 'api123xyz',
    StageName: '$default',
    AutoDeploy: true
  });
  assert.equal('Tags' in sentCommands[0].input, false);

  assert.equal(cfnResponses.length, 1);
  assert.equal(cfnResponses[0].status, 'SUCCESS');
  assert.equal(cfnResponses[0].details.physicalResourceId, 'api123xyz/$default');
});

test('Custom::HttpApiStage Create handles ConflictException (existing stage) and syncs AutoDeploy without failing', async () => {
  const sentCommands = [];
  const cfnResponses = [];

  const handler = createHandler({
    retryDelayMs: 0,
    client: {
      async send(cmd) {
        sentCommands.push(cmd);
        if (cmd instanceof CreateStageCommand) {
          const conflict = new Error('Stage already exists');
          conflict.name = 'ConflictException';
          throw conflict;
        }
        if (cmd instanceof GetStageCommand) {
          return { StageName: '$default', AutoDeploy: false };
        }
        if (cmd instanceof UpdateStageCommand) {
          return { StageName: '$default', AutoDeploy: true };
        }
        throw new Error('Unexpected command');
      }
    },
    async sendResponse(_event, _context, status, details) {
      cfnResponses.push({ status, details });
    }
  });

  const res = await handler(makeEvent({ RequestType: 'Create' }));
  assert.equal(res.Status, 'SUCCESS');
  assert.equal(res.PhysicalResourceId, 'api123xyz/$default');
  assert.equal(sentCommands.length, 3);
  assert.ok(sentCommands[0] instanceof CreateStageCommand);
  assert.ok(sentCommands[1] instanceof GetStageCommand);
  assert.ok(sentCommands[2] instanceof UpdateStageCommand);
  assert.equal('Tags' in sentCommands[2].input, false);
  assert.equal(cfnResponses[0].status, 'SUCCESS');
});

test('Custom::HttpApiStage retries transient throttling errors cleanly', async () => {
  let attempts = 0;
  const cfnResponses = [];

  const handler = createHandler({
    retryDelayMs: 1,
    maxAttempts: 3,
    client: {
      async send() {
        attempts += 1;
        if (attempts < 3) {
          const throttle = new Error('Rate exceeded');
          throttle.name = 'TooManyRequestsException';
          throw throttle;
        }
        return { StageName: '$default', AutoDeploy: true };
      }
    },
    async sendResponse(_event, _context, status, details) {
      cfnResponses.push({ status, details });
    }
  });

  const res = await handler(makeEvent({ RequestType: 'Create' }));
  assert.equal(attempts, 3);
  assert.equal(res.Status, 'SUCCESS');
  assert.equal(cfnResponses[0].status, 'SUCCESS');
});

test('Custom::HttpApiStage Update modifies stage in place and swaps PhysicalResourceId when ApiId changes', async () => {
  const sentCommands = [];
  const cfnResponses = [];

  const handler = createHandler({
    retryDelayMs: 0,
    client: {
      async send(cmd) {
        sentCommands.push(cmd);
        return { StageName: cmd.input.StageName, AutoDeploy: cmd.input.AutoDeploy };
      }
    },
    async sendResponse(_event, _context, status, details) {
      cfnResponses.push({ status, details });
    }
  });

  // 1. In-place Update (same ApiId)
  const sameRes = await handler(
    makeEvent({
      RequestType: 'Update',
      PhysicalResourceId: 'api123xyz/$default',
      ResourceProperties: { ApiId: 'api123xyz', StageName: '$default', AutoDeploy: 'false' },
      OldResourceProperties: { ApiId: 'api123xyz', StageName: '$default', AutoDeploy: true }
    })
  );
  assert.equal(sameRes.Status, 'SUCCESS');
  assert.equal(sameRes.PhysicalResourceId, 'api123xyz/$default');
  assert.ok(sentCommands[0] instanceof UpdateStageCommand);
  assert.equal(sentCommands[0].input.AutoDeploy, false);
  assert.equal('Tags' in sentCommands[0].input, false);

  // 2. Replacement Update (new ApiId) creates stage on new API with new PhysicalResourceId
  const replaceRes = await handler(
    makeEvent({
      RequestType: 'Update',
      PhysicalResourceId: 'api123xyz/$default',
      ResourceProperties: { ApiId: 'api999new', StageName: '$default', AutoDeploy: true },
      OldResourceProperties: { ApiId: 'api123xyz', StageName: '$default', AutoDeploy: true }
    })
  );
  assert.equal(replaceRes.Status, 'SUCCESS');
  assert.equal(replaceRes.PhysicalResourceId, 'api999new/$default');
  assert.ok(sentCommands[1] instanceof CreateStageCommand);
  assert.equal(sentCommands[1].input.ApiId, 'api999new');
  assert.equal(cfnResponses.length, 2);
});

test('Custom::HttpApiStage Delete deletes existing stage and treats NotFoundException or uncreated stage as SUCCESS', async () => {
  const sentCommands = [];
  const cfnResponses = [];

  const handler = createHandler({
    retryDelayMs: 0,
    client: {
      async send(cmd) {
        sentCommands.push(cmd);
        if (cmd.input.ApiId === 'apiMissing') {
          const nf = new Error('Stage not found');
          nf.name = 'NotFoundException';
          throw nf;
        }
        return {};
      }
    },
    async sendResponse(_event, _context, status, details) {
      cfnResponses.push({ status, details });
    }
  });

  // 1. Existing stage deletion
  const delExisting = await handler(
    makeEvent({
      RequestType: 'Delete',
      PhysicalResourceId: 'api123xyz/$default'
    })
  );
  assert.equal(delExisting.Status, 'SUCCESS');
  assert.ok(sentCommands[0] instanceof DeleteStageCommand);
  assert.deepEqual(sentCommands[0].input, { ApiId: 'api123xyz', StageName: '$default' });

  // 2. Missing stage (404 NotFoundException) still reports SUCCESS
  const delMissing = await handler(
    makeEvent({
      RequestType: 'Delete',
      PhysicalResourceId: 'apiMissing/$default'
    })
  );
  assert.equal(delMissing.Status, 'SUCCESS');

  // 3. Rollback of never-created resource skips DeleteStageCommand and reports SUCCESS
  const delUncreated = await handler(
    makeEvent({
      RequestType: 'Delete',
      PhysicalResourceId: '2026/12/20/[$LATEST]abcdef'
    })
  );
  assert.equal(parsePhysicalId('2026/12/20/[$LATEST]abcdef'), null);
  assert.equal(delUncreated.Status, 'SUCCESS');
  assert.equal(sentCommands.length, 2);
  assert.equal(cfnResponses.filter((r) => r.status === 'SUCCESS').length, 3);
});

test('Custom::HttpApiStage sends FAILED to ResponseURL and cleans up newly created stage if post-create step throws', async () => {
  const sentCommands = [];
  const cfnResponses = [];
  let failCallbackOnce = true;

  const handler = createHandler({
    retryDelayMs: 0,
    client: {
      async send(cmd) {
        sentCommands.push(cmd);
        return {};
      }
    },
    async sendResponse(_event, _context, status, details) {
      cfnResponses.push({ status, details });
      if (status === 'SUCCESS' && failCallbackOnce) {
        failCallbackOnce = false;
        throw new Error('Transient ResponseURL error');
      }
    }
  });

  const res = await handler(makeEvent({ RequestType: 'Create' }));
  assert.equal(res.Status, 'FAILED');
  assert.equal(sentCommands.length, 2);
  assert.ok(sentCommands[0] instanceof CreateStageCommand);
  assert.ok(sentCommands[1] instanceof DeleteStageCommand);
  assert.equal(cfnResponses.at(-1).status, 'FAILED');
});

test('sendCfnResponse PUTs valid CloudFormation JSON payload to HTTP ResponseURL', async () => {
  let received = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received = {
        method: req.method,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8'))
      };
      res.statusCode = 200;
      res.end('OK');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = server.address().port;
    await sendCfnResponse(
      makeEvent({ ResponseURL: `http://127.0.0.1:${port}/cfn-cb?token=abc` }),
      { logStreamName: 'log-stream-1' },
      'SUCCESS',
      { physicalResourceId: 'api123xyz/$default', data: { StageName: '$default' } }
    );
    assert.equal(received.method, 'PUT');
    assert.equal(received.body.Status, 'SUCCESS');
    assert.equal(received.body.PhysicalResourceId, 'api123xyz/$default');
    assert.equal(received.body.LogicalResourceId, 'SecretSantaHttpApiDefaultStage');
    assert.deepEqual(received.body.Data, { StageName: '$default' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('backend/template.yaml configures tag-free Custom::HttpApiStage with narrow IAM permissions and safe route dependencies', () => {
  const tpl = fs.readFileSync(path.resolve(__dirname, '../template.yaml'), 'utf8');
  assert.doesNotMatch(tpl, /AWS::ApiGatewayV2::Stage/);
  assert.doesNotMatch(tpl, /AWS::Serverless::HttpApi/);
  assert.doesNotMatch(tpl, /apigateway:TagResource|apigateway:UntagResource|apigateway:\*/);
  assert.match(tpl, /Type:\s*Custom::HttpApiStage/);
  assert.match(tpl, /ServiceToken:\s*!GetAtt HttpApiStageManagerFunction\.Arn/);
  assert.match(tpl, /Handler:\s*src\/handlers\/httpApiStageCustomResource\.handler/);
  assert.match(tpl, /arn:aws:apigateway:\$\{AWS::Region\}::\/apis\/\$\{SecretSantaHttpApi\}\/stages/);
  assert.match(tpl, /arn:aws:apigateway:\$\{AWS::Region\}::\/apis\/\$\{SecretSantaHttpApi\}\/stages\/\*/);
});
