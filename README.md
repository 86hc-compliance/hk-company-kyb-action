# 86HC Hong Kong Company KYB Check (GitHub Action)

Verify Hong Kong legal entities, validate **8-digit Business Registration Numbers (`BRN` / `UBI`)** for IRS `Form W-8BEN-E` Foreign TIN compliance, check live vs. dissolved status, and audit **Form `NAR1`** Annual Return schedules directly inside GitHub Actions workflows.

Powered by the official **86HC Streamable HTTP MCP endpoint** (`https://www.86hc.com/wp-json/hkquery/v1/mcp/rpc`) covering **3.94M+** Hong Kong companies under the Companies Ordinance (Cap. 622) and Business Registration Ordinance (Cap. 310).

> **Key Statutory Distinction:** Under Hong Kong's Unique Business Identifier (UBI) regime effective 27 December 2023, the legacy 7-digit Companies Registry Number (`CR No.`) ceased issuing at `3352767`. Use the **8-digit `BRN` / `UBI`** as the official Taxpayer Identification Number (`Foreign TIN`) on IRS `Form W-8BEN-E`—never the legacy `CR No.`.

## Zero-Key Quick Start

No API key is required for light CI checks (zero-key free tier: **15 searches/filing-index queries** and **3 full company profile lookups** per day per IP). Supply an optional `hkq_live_...` key stored in GitHub Secrets for higher daily quotas (50 free/day, or 300/day for paid accounts).

```yaml
name: Verify Hong Kong Vendors

on:
  pull_request:
    paths:
      - 'vendors/hk-suppliers.csv'

jobs:
  kyb-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Run 86HC KYB Verification
        id: kyb
        uses: 86hc-compliance/hk-company-kyb-action@v1
        with:
          file: vendors/hk-suppliers.csv
          mode: detail
          api-key: ${{ secrets.HK_COMPANY_API_KEY }}
          fail-on-dissolved: 'true'
          fail-on-not-found: 'true'

      - name: Print Summary Counts
        run: |
          echo "Matched: ${{ steps.kyb.outputs.matched-count }}"
          echo "Live: ${{ steps.kyb.outputs.live-count }}"
          echo "Dissolved: ${{ steps.kyb.outputs.dissolved-count }}"
```

## Verification Modes

| Mode | Underlying MCP Tool | Detail Credits | Purpose |
| :--- | :--- | :--- | :--- |
| `detail` *(default)* | `batch_get_company_details` | 1 per company | Batches up to 10 identifiers per call. Returns legal English & Traditional Chinese names, 8-digit `BRN` / `UBI`, legacy `CR No.`, live/dissolved status, registered office, former names, and verified ICRIS filing summary. |
| `search` | `search_companies` | 0 (shared search quota) | Keyword or identifier search across 3.94M+ Hong Kong entities. |
| `annual-return` | `inspect_annual_return_compliance` | 0 (100% free) | Anniversary date, 42-day `Form NAR1` statutory deadline, Companies Registry tiered late fees (`HK$ 105–3,480`), and IRD `BRC` renewal schedule. |
| `name-check` | `check_company_name_availability` | 0 (100% free) | Cap. 622 proposed English/Chinese name availability check, restricted-word screening, and bank KYC friendliness check. |

## Inputs

| Input | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `query` | No | `""` | Single identifier (`8-digit BRN`, `BRC` number such as `66820292-000-10-26-2`, legacy `7-digit CR No.`, or company name). |
| `queries` | No | `""` | Multiple identifiers separated by newlines or commas. |
| `file` | No | `""` | UTF-8 text or CSV file path (reads first column; skips `#` comments and common header names). |
| `mode` | No | `detail` | One of `detail`, `search`, `annual-return`, or `name-check`. |
| `api-key` | No | `""` | Optional `hkq_live_...` key for higher daily quota. |
| `lang` | No | `en` | Response language: `en`, `tc`, or `sc`. |
| `fail-on-dissolved` | No | `'false'` | Exit with status `1` if any matched entity is dissolved or deregistered. |
| `fail-on-not-found` | No | `'false'` | Exit with status `1` if any queried identifier returns no match. |
| `write-summary` | No | `'true'` | Append a Markdown verification table and source attribution to `GITHUB_STEP_SUMMARY`. |
| `endpoint` | No | `https://www.86hc.com/wp-json/hkquery/v1/mcp/rpc` | Custom MCP JSON-RPC 2.0 endpoint override. |

## Outputs

- `results-json`: Structured JSON array of verification results.
- `matched-count`: Total matched entities returned.
- `live-count`: Number of matched entities currently `Live`.
- `dissolved-count`: Number of matched entities marked dissolved / deregistered.
- `not-found-count`: Number of queried identifiers with no matching record.

## Free Annual Return (`Form NAR1`) Check Example

```yaml
- uses: 86hc-compliance/hk-company-kyb-action@v1
  with:
    query: '66820292-000-10-26-2'
    mode: annual-return
```

BRC branch suffixes (`-000-10-26-2`) are automatically normalized to the 8-digit `BRN` (`66820292`).

## Related 86HC Open-Source Integrations

- **MCP Server & OpenAPI 3.1.0**: [86hc-compliance/hongkong-company-mcp](https://github.com/86hc-compliance/hongkong-company-mcp)
- **VS Code & Cursor Extension**: [86hc-compliance/hongkong-company-vscode](https://github.com/86hc-compliance/hongkong-company-vscode)
- **Browser Extension (Chrome Web Store)**: [86HC — Hong Kong Company & BRN Lookup](https://chromewebstore.google.com/detail/86hc-%E2%80%94-hong-kong-company/pamnjmmebloibgekoojbobbaoocockki)
- **Open Macro Census Datasets (`CC BY 4.0`)**: [86hc-compliance/hk-statutory-compliance-datasets](https://github.com/86hc-compliance/hk-statutory-compliance-datasets)
- **Corporate Due Diligence Hub**: [86hc.com/en/due-diligence](https://www.86hc.com/en/due-diligence)

---

<sub>Source: 86hc.com (HC BUSINESS LIMITED, CR No. 2442486, BRN: 66820292, Licensed TCSP: TC006431) · Support: support@86hc.com · MIT License</sub>
