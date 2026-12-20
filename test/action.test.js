'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  normalizeIdentifier,
  loadIdentifiers,
  run,
} = require('../src/index');

function mockRpcResponse(payload) {
  return {
    ok: true,
    status: 200,
    async text() {
      return JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        },
      });
    },
  };
}

test('normalizeIdentifier strips BRC branch suffix', () => {
  assert.equal(normalizeIdentifier('66820292-000-10-26-2'), '66820292');
  assert.equal(normalizeIdentifier('  "12345678-001"  '), '12345678');
  assert.equal(normalizeIdentifier('2442486'), '2442486');
  assert.equal(normalizeIdentifier('HC BUSINESS LIMITED'), 'HC BUSINESS LIMITED');
});

test('loadIdentifiers parses query, queries, and CSV file with deduplication', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '86hc-act-'));
  const csvPath = path.join(tmpDir, 'vendors.csv');
  fs.writeFileSync(
    csvPath,
    'brn,note\n66820292-000-10-26-2,self\n# comment\n"12345678",vendor\n66820292,dup\n',
    'utf8'
  );
  try {
    const ids = loadIdentifiers({
      query: '2442486',
      queries: '12345678, ACME LIMITED',
      filePath: csvPath,
    });
    assert.deepEqual(ids, ['2442486', '12345678', 'ACME LIMITED', '66820292']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detail mode writes outputs, summary, and triggers fail gates', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '86hc-act-out-'));
  const outputPath = path.join(tmpDir, 'output.txt');
  const summaryPath = path.join(tmpDir, 'summary.md');

  let capturedHeaders = null;
  let capturedBody = null;

  const fetchImpl = async (_url, init) => {
    capturedHeaders = init.headers;
    capturedBody = JSON.parse(init.body);
    return mockRpcResponse({
      success: true,
      companies: [
        {
          brn: '66820292',
          cr_no: '2442486',
          name_en: 'HC BUSINESS LIMITED',
          name_zh_tc: '恒誠商務有限公司',
          status: 'Live',
          status_code: 'live',
          company_url: 'https://www.86hc.com/en/hc-business-limited',
        },
        {
          brn: '99999991',
          cr_no: '1000001',
          name_en: 'OLD SHELL LIMITED',
          status: 'Dissolved',
          status_code: 'dissolved',
        },
      ],
    });
  };

  try {
    const res = await run({
      queries: '66820292-000-10-26-2\n99999991\n00000000',
      mode: 'detail',
      apiKey: 'hkq_live_testkey',
      failOnDissolved: true,
      failOnNotFound: true,
      outputPath,
      summaryPath,
      fetchImpl,
    });

    assert.equal(capturedHeaders['X-API-Key'], 'hkq_live_testkey');
    assert.equal(capturedHeaders.Authorization, 'Bearer hkq_live_testkey');
    assert.equal(capturedBody.params.name, 'batch_get_company_details');
    assert.deepEqual(capturedBody.params.arguments.companies, ['66820292', '99999991', '00000000']);

    assert.equal(res.counts.matched, 2);
    assert.equal(res.counts.live, 1);
    assert.equal(res.counts.dissolved, 1);
    assert.equal(res.counts.notFound, 1);
    assert.equal(res.shouldFail, true);

    const outContent = fs.readFileSync(outputPath, 'utf8');
    assert.match(outContent, /matched-count<</);
    assert.match(outContent, /dissolved-count<</);
    assert.match(outContent, /not-found-count<</);

    const summary = fs.readFileSync(summaryPath, 'utf8');
    assert.match(summary, /8-Digit BRN \(UBI\)/);
    assert.match(summary, /HC BUSINESS LIMITED/);
    assert.match(summary, /TC006431/);
    assert.match(summary, /00000000/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('annual-return mode calls inspect_annual_return_compliance', async () => {
  let calledTool = '';
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calledTool = body.params.name;
    return mockRpcResponse({
      success: true,
      company: {
        name_en: 'HC BUSINESS LIMITED',
        br_no: '66820292',
        status: 'Live',
        is_dissolved: false,
      },
      compliance_schedule: {
        cr_deadline: '2027-12-07',
        brc_deadline: '2027-11-26',
        latest_ar_date: '2026-11-03',
      },
    });
  };
  const res = await run({
    query: '66820292',
    mode: 'annual-return',
    fetchImpl,
  });
  assert.equal(calledTool, 'inspect_annual_return_compliance');
  assert.equal(res.counts.live, 1);
  assert.equal(res.counts.dissolved, 0);
  assert.equal(res.shouldFail, false);
  assert.match(res.summaryMarkdown, /2027-12-07/);
});

test('name-check mode routes CJK to name_zh and English to name_en', async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.params.arguments);
    return mockRpcResponse({
      success: true,
      available: true,
      summary: 'No exact conflict found.',
    });
  };
  const res = await run({
    queries: 'APEX CLOUD TECH LIMITED\n鼎雲科技有限公司',
    mode: 'name-check',
    fetchImpl,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name_en, 'APEX CLOUD TECH LIMITED');
  assert.equal(calls[1].name_zh, '鼎雲科技有限公司');
  assert.equal(res.counts.matched, 2);
  assert.match(res.summaryMarkdown, /Available/);
});

test('search mode handles empty results gracefully', async () => {
  const fetchImpl = async () => mockRpcResponse({ success: true, companies: [] });
  const res = await run({
    query: 'NONEXISTENT_XYZ_999999',
    mode: 'search',
    failOnNotFound: false,
    fetchImpl,
  });
  assert.equal(res.counts.matched, 0);
  assert.equal(res.counts.notFound, 1);
  assert.equal(res.shouldFail, false);
});
