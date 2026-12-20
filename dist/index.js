'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ENDPOINT = 'https://www.86hc.com/wp-json/hkquery/v1/mcp/rpc';
const ATTRIBUTION_BASE = 'Source: 86hc.com (HC BUSINESS LIMITED, BRN: 66820292, Licensed TCSP: TC006431)';
const VALID_MODES = new Set(['detail', 'search', 'annual-return', 'name-check']);
const VALID_LANGS = new Set(['en', 'tc', 'sc']);

function getInput(name, env = process.env) {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  if (Object.prototype.hasOwnProperty.call(env, key)) {
    return String(env[key] ?? '').trim();
  }
  const altKey = `INPUT_${name.replace(/-/g, '_').toUpperCase()}`;
  return String(env[altKey] ?? '').trim();
}

function parseBool(value) {
  return /^(true|1|yes|on)$/i.test(String(value || '').trim());
}

/**
 * Strip BRC branch suffixes such as "66820292-000-10-26-2" -> "66820292".
 */
function normalizeIdentifier(raw) {
  const trimmed = String(raw || '').trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return '';
  const brcMatch = trimmed.match(/^(\d{8})-\d{3}(?:-\d{2}-\d{2}-\d+)?$/);
  if (brcMatch) {
    return brcMatch[1];
  }
  return trimmed;
}

function parseIdentifiersFromText(text) {
  if (!text) return [];
  return text
    .split(/[\r\n,]+/)
    .map((item) => normalizeIdentifier(item))
    .filter((item) => item && !item.startsWith('#'));
}

function loadIdentifiers({ query, queries, filePath, cwd = process.cwd() }) {
  const collected = [];
  if (query) {
    const norm = normalizeIdentifier(query);
    if (norm) collected.push(norm);
  }
  if (queries) {
    collected.push(...parseIdentifiersFromText(queries));
  }
  if (filePath) {
    const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(cwd, filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Input file not found: ${resolved}`);
    }
    const content = fs.readFileSync(resolved, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line || line.startsWith('#')) continue;
      // Extract first CSV column safely
      let firstCol = line;
      if (line.startsWith('"')) {
        const endQuote = line.indexOf('"', 1);
        firstCol = endQuote > 0 ? line.slice(1, endQuote) : line.slice(1);
      } else if (line.includes(',')) {
        firstCol = line.split(',')[0];
      }
      const norm = normalizeIdentifier(firstCol);
      // Skip common CSV headers on the first non-empty line
      if (i === 0 && /^(identifier|query|brn|cr_no|cr|company|company_name|name|entity)$/i.test(norm)) {
        continue;
      }
      if (norm) collected.push(norm);
    }
  }
  return Array.from(new Set(collected));
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

function extractMcpText(rpcPayload) {
  if (!rpcPayload || typeof rpcPayload !== 'object') {
    throw new Error('Invalid empty JSON-RPC response from 86hc.com MCP.');
  }
  if (rpcPayload.error) {
    throw new Error(`MCP error ${rpcPayload.error.code || -32603}: ${rpcPayload.error.message || 'Unknown error'}`);
  }
  const result = rpcPayload.result || {};
  const content = Array.isArray(result.content) ? result.content : [];
  const textPart = content.find((c) => c && typeof c.text === 'string');
  const rawText = textPart ? textPart.text : '';
  if (result.isError) {
    throw new Error(rawText || 'MCP tool returned an error.');
  }
  if (!rawText) return result;
  try {
    return JSON.parse(rawText);
  } catch (_err) {
    return { raw_text: rawText };
  }
}

async function callMcpTool({ endpoint, apiKey, toolName, args, fetchImpl = globalThis.fetch }) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch is unavailable. Node.js 20+ is required.');
  }
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'User-Agent': '86HC-GitHub-Action/1.0.0 (+https://www.86hc.com)',
  };
  if (apiKey) {
    headers['X-API-Key'] = apiKey;
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  const cleanedArgs = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (v !== undefined && v !== null && v !== '') {
      cleanedArgs[k] = v;
    }
  }
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: cleanedArgs,
    },
  });
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined,
  });
  const raw = await res.text();
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(raw);
      message = parsed?.error?.message || parsed?.message || message;
    } catch (_err) {
      // keep HTTP status message
    }
    throw new Error(`86hc.com MCP request failed: ${message}`);
  }
  const parsed = JSON.parse(raw);
  return extractMcpText(parsed);
}

function isDissolvedStatus(entity) {
  if (!entity || typeof entity !== 'object') return false;
  if (entity.is_dissolved === true) return true;
  const code = String(entity.status_code || '').toLowerCase();
  if (code && ['dissolved', 'deregistered', 'struck_off', 'wound_up'].includes(code)) return true;
  const status = String(entity.status || '');
  return /dissolv|deregister|struck\s*off|wound\s*up|已解散|已告解散|已撤銷|已撤销|已除名/i.test(status);
}

function isLiveStatus(entity) {
  if (!entity || typeof entity !== 'object') return false;
  if (isDissolvedStatus(entity)) return false;
  if (entity.is_dissolved === false) return true;
  const code = String(entity.status_code || '').toLowerCase();
  if (code === 'live') return true;
  const status = String(entity.status || '');
  return /\blive\b|仍註冊|仍注册|在業|在业/i.test(status);
}

function containsCjk(value) {
  return /[\u3400-\u9fff]/.test(String(value || ''));
}

function escapeMd(val) {
  return String(val ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—';
}

function formatStatusLabel(entity, lang = 'en') {
  if (!entity || typeof entity !== 'object') return '—';
  if (lang === 'en') {
    if (isDissolvedStatus(entity)) return 'Dissolved';
    if (isLiveStatus(entity)) return 'Live';
  }
  return entity.status || '—';
}

function formatSummaryMarkdown({ mode, lang = 'en', rows, counts, notFoundItems }) {
  const lines = [];
  lines.push('### 86HC Hong Kong Company KYB Check');
  lines.push('');
  lines.push(
    `**Mode:** \`${mode}\` · **Matched:** ${counts.matched} · **Live:** ${counts.live} · **Dissolved:** ${counts.dissolved} · **Not Found:** ${counts.notFound}`
  );
  lines.push('');

  if (mode === 'detail' || mode === 'search') {
    lines.push('| Identifier | Company Name | 8-Digit BRN (UBI) | Legacy CR No. | Status | URL |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const r of rows) {
      const name = r.name_en || r.name_zh_tc || r.name_zh || r.name_zh_sc || '—';
      const brn = r.brn || r.br_no || '—';
      const cr = r.cr_no || '—';
      const status = formatStatusLabel(r, lang);
      const url = r.company_url || r.company_url_en || '';
      const urlCell = url ? `[View Dossier](${url})` : '—';
      lines.push(`| \`${escapeMd(r.query || brn || cr)}\` | ${escapeMd(name)} | \`${escapeMd(brn)}\` | \`${escapeMd(cr)}\` | ${escapeMd(status)} | ${urlCell} |`);
    }
  } else if (mode === 'annual-return') {
    lines.push('| Identifier | Company Name | 8-Digit BRN (UBI) | Status | CR NAR1 Deadline | BRC Deadline | Latest NAR1 |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const r of rows) {
      const c = r.company || {};
      const s = r.compliance_schedule || {};
      const name = c.name_en || c.name_zh || '—';
      const brn = c.br_no || c.brn || '—';
      const latest = s.latest_ar_date ? `${s.latest_ar_date}` : '—';
      lines.push(`| \`${escapeMd(r.query || brn)}\` | ${escapeMd(name)} | \`${escapeMd(brn)}\` | ${escapeMd(formatStatusLabel(c, lang))} | \`${escapeMd(s.cr_deadline)}\` | \`${escapeMd(s.brc_deadline)}\` | ${escapeMd(latest)} |`);
    }
  } else if (mode === 'name-check') {
    lines.push('| Proposed Name | Available / Status | Summary |');
    lines.push('| :--- | :--- | :--- |');
    for (const r of rows) {
      const status = r.availability_status || r.overall_status || (r.available === true ? 'Available' : r.available === false ? 'Conflict / Restricted' : 'Checked');
      const summary = r.summary || r.message || r.recommendation || '—';
      lines.push(`| ${escapeMd(r.query)} | ${escapeMd(status)} | ${escapeMd(summary)} |`);
    }
  }

  if (notFoundItems.length > 0) {
    lines.push('');
    lines.push(`> **Not Found:** ${notFoundItems.map((q) => `\`${escapeMd(q)}\``).join(', ')}`);
  }

  lines.push('');
  lines.push(`<sub>${ATTRIBUTION_BASE} - https://www.86hc.com/en/due-diligence</sub>`);
  lines.push('');
  return lines.join('\n');
}

function writeOutput(outputPath, key, value) {
  if (!outputPath) return;
  const str = String(value);
  const delimiter = `EOF_86HC_${Math.random().toString(36).slice(2)}`;
  fs.appendFileSync(outputPath, `${key}<<${delimiter}\n${str}\n${delimiter}\n`, 'utf8');
}

function annotateError(msg) {
  process.stdout.write(`::error::${String(msg).replace(/\r?\n/g, ' ')}\n`);
}

function annotateWarning(msg) {
  process.stdout.write(`::warning::${String(msg).replace(/\r?\n/g, ' ')}\n`);
}

async function run(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const query = options.query !== undefined ? options.query : getInput('query', env);
  const queries = options.queries !== undefined ? options.queries : getInput('queries', env);
  const filePath = options.file !== undefined ? options.file : getInput('file', env);
  const mode = (options.mode || getInput('mode', env) || 'detail').toLowerCase();
  const apiKey = options.apiKey !== undefined ? options.apiKey : getInput('api-key', env);
  const lang = (options.lang || getInput('lang', env) || 'en').toLowerCase();
  const failOnDissolved = options.failOnDissolved !== undefined ? Boolean(options.failOnDissolved) : parseBool(getInput('fail-on-dissolved', env));
  const failOnNotFound = options.failOnNotFound !== undefined ? Boolean(options.failOnNotFound) : parseBool(getInput('fail-on-not-found', env));
  const writeSummary = options.writeSummary !== undefined ? Boolean(options.writeSummary) : (getInput('write-summary', env) === '' ? true : parseBool(getInput('write-summary', env)));
  const endpoint = options.endpoint || getInput('endpoint', env) || DEFAULT_ENDPOINT;

  if (!VALID_MODES.has(mode)) {
    throw new Error(`Unsupported mode "${mode}". Allowed: detail, search, annual-return, name-check.`);
  }
  if (!VALID_LANGS.has(lang)) {
    throw new Error(`Unsupported lang "${lang}". Allowed: en, tc, sc.`);
  }

  const identifiers = loadIdentifiers({ query, queries, filePath, cwd: options.cwd || process.cwd() });
  if (identifiers.length === 0) {
    throw new Error('No company identifiers provided. Set input "query", "queries", or "file".');
  }

  const rows = [];
  const notFoundItems = [];
  let liveCount = 0;
  let dissolvedCount = 0;

  if (mode === 'detail') {
    const batches = chunkArray(identifiers, 10);
    for (const batch of batches) {
      const data = await callMcpTool({
        endpoint,
        apiKey,
        toolName: 'batch_get_company_details',
        args: { companies: batch, lang },
        fetchImpl,
      });
      const companies = Array.isArray(data.companies) ? data.companies : [];
      const foundKeys = new Set();
      for (const comp of companies) {
        if (!comp || typeof comp !== 'object') continue;
        if (comp.found === false || comp.error) {
          const miss = comp.query || comp.identifier || '';
          if (miss) notFoundItems.push(String(miss));
          continue;
        }
        const entry = { ...comp };
        if (comp.brn) foundKeys.add(String(comp.brn).trim().toLowerCase());
        if (comp.br_no) foundKeys.add(String(comp.br_no).trim().toLowerCase());
        if (comp.cr_no) foundKeys.add(String(comp.cr_no).trim().toLowerCase());
        if (comp.name_en) foundKeys.add(String(comp.name_en).trim().toLowerCase());
        if (comp.name_zh_tc) foundKeys.add(String(comp.name_zh_tc).trim().toLowerCase());
        if (comp.name_zh_sc) foundKeys.add(String(comp.name_zh_sc).trim().toLowerCase());
        if (comp.query) foundKeys.add(String(comp.query).trim().toLowerCase());
        if (isDissolvedStatus(entry)) dissolvedCount += 1;
        else if (isLiveStatus(entry)) liveCount += 1;
        rows.push(entry);
      }
      const explicitMissing = Array.isArray(data.not_found) ? data.not_found : [];
      for (const miss of explicitMissing) {
        notFoundItems.push(String(miss));
      }
      if (companies.length === 0 && explicitMissing.length === 0) {
        notFoundItems.push(...batch);
      } else if (explicitMissing.length === 0 && companies.length < batch.length) {
        for (const item of batch) {
          if (!foundKeys.has(item.toLowerCase())) {
            notFoundItems.push(item);
          }
        }
      }
    }
  } else if (mode === 'search') {
    for (const item of identifiers) {
      const data = await callMcpTool({
        endpoint,
        apiKey,
        toolName: 'search_companies',
        args: { query: item, limit: 5, lang },
        fetchImpl,
      });
      const companies = Array.isArray(data.companies) ? data.companies : [];
      if (companies.length === 0) {
        notFoundItems.push(item);
        continue;
      }
      for (const comp of companies) {
        const entry = { query: item, ...comp };
        if (isDissolvedStatus(entry)) dissolvedCount += 1;
        else if (isLiveStatus(entry)) liveCount += 1;
        rows.push(entry);
      }
    }
  } else if (mode === 'annual-return') {
    for (const item of identifiers) {
      const data = await callMcpTool({
        endpoint,
        apiKey,
        toolName: 'inspect_annual_return_compliance',
        args: { identifier: item, lang },
        fetchImpl,
      });
      if (!data || data.success === false || !data.company) {
        notFoundItems.push(item);
        continue;
      }
      const entry = { query: item, ...data };
      if (isDissolvedStatus(data.company)) dissolvedCount += 1;
      else if (isLiveStatus(data.company)) liveCount += 1;
      rows.push(entry);
    }
  } else if (mode === 'name-check') {
    for (const item of identifiers) {
      const args = containsCjk(item) ? { name_zh: item, lang } : { name_en: item, lang };
      const data = await callMcpTool({
        endpoint,
        apiKey,
        toolName: 'check_company_name_availability',
        args,
        fetchImpl,
      });
      if (!data || data.success === false) {
        notFoundItems.push(item);
        continue;
      }
      rows.push({ query: item, ...data });
    }
  }

  const dedupNotFound = Array.from(new Set(notFoundItems));
  const counts = {
    matched: rows.length,
    live: liveCount,
    dissolved: dissolvedCount,
    notFound: dedupNotFound.length,
  };

  const resultsJson = JSON.stringify(rows);
  const outputPath = options.outputPath !== undefined ? options.outputPath : env.GITHUB_OUTPUT;
  const summaryPath = options.summaryPath !== undefined ? options.summaryPath : env.GITHUB_STEP_SUMMARY;

  writeOutput(outputPath, 'results-json', resultsJson);
  writeOutput(outputPath, 'matched-count', counts.matched);
  writeOutput(outputPath, 'live-count', counts.live);
  writeOutput(outputPath, 'dissolved-count', counts.dissolved);
  writeOutput(outputPath, 'not-found-count', counts.notFound);

  const summaryMarkdown = formatSummaryMarkdown({ mode, lang, rows, counts, notFoundItems: dedupNotFound });
  if (writeSummary && summaryPath) {
    fs.appendFileSync(summaryPath, summaryMarkdown, 'utf8');
  }

  if (counts.dissolved > 0 && !failOnDissolved) {
    annotateWarning(`${counts.dissolved} Hong Kong entit${counts.dissolved === 1 ? 'y is' : 'ies are'} dissolved or deregistered.`);
  }
  if (counts.notFound > 0 && !failOnNotFound) {
    annotateWarning(`${counts.notFound} identifier${counts.notFound === 1 ? '' : 's'} returned no matching Hong Kong entity: ${dedupNotFound.join(', ')}`);
  }

  let shouldFail = false;
  if (failOnDissolved && counts.dissolved > 0) {
    annotateError(`KYB check failed: ${counts.dissolved} matched Hong Kong entit${counts.dissolved === 1 ? 'y is' : 'ies are'} dissolved or deregistered.`);
    shouldFail = true;
  }
  if (failOnNotFound && counts.notFound > 0) {
    annotateError(`KYB check failed: ${counts.notFound} identifier${counts.notFound === 1 ? '' : 's'} not found (${dedupNotFound.join(', ')}).`);
    shouldFail = true;
  }

  return {
    rows,
    counts,
    notFoundItems: dedupNotFound,
    summaryMarkdown,
    shouldFail,
  };
}

if (require.main === module) {
  run()
    .then((result) => {
      if (result.shouldFail) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      annotateError(err && err.message ? err.message : String(err));
      process.exitCode = 1;
    });
}

module.exports = {
  DEFAULT_ENDPOINT,
  ATTRIBUTION_BASE,
  normalizeIdentifier,
  parseIdentifiersFromText,
  loadIdentifiers,
  chunkArray,
  extractMcpText,
  isDissolvedStatus,
  isLiveStatus,
  formatSummaryMarkdown,
  run,
};
