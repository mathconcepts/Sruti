# Sruti (श्रुति) — Decision DNA for Volunteer-Driven Schools

> *"That which is heard"* — the agent listens, structures, remembers.

**Sruti** is an open-source, self-hosted decision ledger for volunteer-driven schools and nonprofits. It watches your WhatsApp group conversations, detects when a decision is made, coaches the proposer to structure the reasoning, and builds a **causal graph** of every decision — so you can always answer *"why did we choose X?"*

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Docker](https://img.shields.io/badge/Docker-ghcr.io-blue)](https://ghcr.io)
[![Bun](https://img.shields.io/badge/runtime-Bun-ff69b4)](https://bun.sh)

---

## The Problem

Volunteer projects fail predictably: decisions are made in WhatsApp, on calls, in hallway conversations — and disappear. Six weeks later, nobody can answer "why did we pick Firebase?" or "what alternatives did we consider?" The reasoning evaporates.

Existing tools all miss this:
- **PM tools** (Jira, Linear, Notion) are task-first; decisions are buried in comments
- **ADR tools** assume developers writing markdown in git repos — non-dev volunteers won't touch them
- **Meeting-note tools** are bound to synchronous meetings; volunteer projects live in async chat

## The Solution

Sruti sits in your WhatsApp group and:

1. **Detects** decision-shaped messages (`"We are going with Firebase"`, `"Confirmed: X"`)
2. **Prompts** the proposer with an in-thread emoji confirm (`👍 / ❌ / 🤫`)
3. **Coaches** with a pre-filled DM: *"Alternatives I see: [draft]. Trade-off: [draft]. Affected: [draft]."*
4. **Commits** the structured decision to a queryable ledger
5. **Links** decisions in a causal graph — parent decisions, siblings, contradictions

**The whoa:** ask "why did we do X?" and you get a subgraph of reasoning, not a row.

```
DEC-2026-05-15-use-firebase
  ← parent: DEC-2026-05-01-must-use-free-tier
  → sibling: DEC-2026-05-15-considered-supabase
  → contradicts: DEC-2026-05-10-prefer-self-hosted
```

---

## Quick Start

### Prerequisites

- A WhatsApp number for the bot (dedicated number recommended)
- An [Anthropic API key](https://console.anthropic.com) (~$0.50/day at SLMTS volume)
- Docker, or [Bun](https://bun.sh) 1.1+

### Option A — Docker (recommended for production)

```bash
# 1. Clone the repo
git clone https://github.com/YOUR_ORG/sruti
cd sruti

# 2. Configure your school
cp schools/slmts/config.yaml schools/your-school/config.yaml
cp schools/slmts/redaction.yaml schools/your-school/redaction.yaml
cp schools/slmts/prompts.yaml schools/your-school/prompts.yaml
# Edit schools/your-school/config.yaml with your school's details

# 3. Set env vars
cp .env.example .env
echo "ANTHROPIC_API_KEY=sk-ant-..." >> .env
echo "SCHOOL_ID=your-school" >> .env

# 4. Start
docker compose up -d

# 5. Scan the QR code to pair WhatsApp
docker compose logs -f sruti
# A QR code will appear — scan it with the bot's WhatsApp number
```

### Option B — Bun (development)

```bash
git clone https://github.com/YOUR_ORG/sruti
cd sruti
bun install
cp .env.example .env
# Edit .env with your API key
bun run dev
```

---

## Hosting Recipes

### Fly.io (~$5/mo, recommended)

```bash
fly launch --name sruti-slmts --region sin
fly volumes create sruti_data --size 1
fly secrets set ANTHROPIC_API_KEY=sk-ant-...
fly secrets set SCHOOL_ID=slmts
fly deploy
```

> **Why paid?** Baileys (WhatsApp ingestion) requires a persistent process and durable session storage. Free-tier dynos sleep and lose the WhatsApp session. The $5/mo paid machine stays alive.

### Hetzner / DigitalOcean VPS (~$5/mo)

```bash
# On your VPS:
docker compose up -d
# The data/ directory persists the SQLite DB and Baileys session on disk
```

### Raspberry Pi (home server, free)

```bash
# On your Pi:
bun install
bun run dev
# Use a static IP or a free ngrok tunnel for the web viewer
```

---

## CLI Reference

```bash
# Seed the ledger from existing documents
bun run sruti seed docs/strategy.md docs/notes.md

# Dry-run seed (preview extracted decisions without writing)
bun run sruti seed --dry-run docs/strategy.md

# Recompute causal graph edges across all decisions (run after bulk seed)
bun run sruti reindex

# Purge a decision and its source message (GDPR / PII removal)
bun run sruti purge --dec-id DEC-2026-05-24-use-firebase
bun run sruti purge --message-id <db-message-id>
```

---

## Web Viewer

The ledger viewer is served at `http://localhost:3001` and includes:
- **List view** — all decisions, filterable by epic/tag/status
- **Detail view** — full decision with coach-confirmed fields
- **Graph view** — d3-force causal graph: click any node to walk the "why?"
- **Subgraph URL** — `/dec/{unguessable-slug}` is shareable (optional HTTP basic auth)

---

## In-Thread Commands

Volunteers can edit decisions by replying in the WhatsApp group:

```
/edit DEC-2026-05-24-use-firebase alt=Supabase; tradeoff=Less TypeScript support; affected=3.2
```

The bot validates the DEC-ID, applies the diff, and posts a confirmation linking to the updated decision page.

---

## Multi-School Setup

Sruti is multi-tenant from v1. Each school runs its own instance with its own config:

```
schools/
  slmts/
    config.yaml
    prompts.yaml      # Telugu + English coach prompts
    taxonomy.yaml
    redaction.yaml    # adult name allowlist + PII patterns
  rr/
    config.yaml
    prompts.yaml
    ...
```

To onboard a new school:
```bash
cp -r schools/slmts schools/rr
# Edit schools/rr/config.yaml
docker run -v ./schools:/app/schools -v ./data:/app/data \
  -e SCHOOL_ID=rr -e ANTHROPIC_API_KEY=... \
  ghcr.io/YOUR_ORG/sruti:latest
```

---

## Architecture

```
WhatsApp Group
      │
      ▼
  Baileys adapter
  (src/adapters/whatsapp/)
      │
      ▼
  Redaction layer              ← scrubs PII before any LLM call
  (src/redaction/)
      │
      ▼
  Decision Classifier          ← claude-haiku, ≤5s in-thread reply target
  (src/classifier/)
      │  "decision-shaped"
      ▼
  In-thread confirm prompt
      │  👍 from proposer
      ▼
  Coach Flow                   ← drafts alternatives, trade-off, affected
  (src/coach/)
      │
      ▼
  Edge Inferrer                ← parent / sibling causal links
  (src/graph/edges.ts)
      │
      ▼
  SQLite ledger (WAL mode)     ← decisions + decision_edges + audit trail
  (src/db/)
      │
      ▼
  Contradiction Detector       ← cosine similarity + LLM verification
  (src/contradiction/)
      │
      ▼
  Next.js viewer + REST API
  (web/)
```

### Data privacy

- **Redact-then-send**: PII is scrubbed by regex + adult-name allowlist *before* any message is sent to the Anthropic API
- **Raw messages are never stored** — only the redacted body and a SHA256 hash of the original
- **Unguessable decision URLs** — 16-char random slugs, never publicly indexed
- **Purge path** — `sruti purge --dec-id X` removes the decision, its source message, and all traceable data
- **No telemetry** — Sruti does not phone home

---

## Configuration Reference

| Env var | Default | Description |
|---|---|---|
| `ANTHROPIC_API_KEY` | *(required)* | Anthropic API key |
| `SCHOOL_ID` | `slmts` | Active school config to load |
| `DATA_DIR` | `./data` | SQLite DB + Baileys session directory |
| `SCHOOLS_DIR` | `./schools` | School config root |
| `PORT` | `3001` | Web viewer HTTP port |
| `LOG_LEVEL` | `info` | `trace \| debug \| info \| warn \| error` |
| `WEB_AUTH_USER` | *(none)* | Optional HTTP basic auth username |
| `WEB_AUTH_PASS` | *(none)* | Optional HTTP basic auth password |

---

## Roadmap

**v1 (current):**
- WhatsApp ingestion via Baileys
- Decision classifier + Coach DM flow
- Causal graph (parent / sibling / contradicts)
- Contradiction detection (embedding similarity + LLM verify)
- SQLite ledger with full audit trail
- Next.js viewer (list + detail + d3-force graph)
- Seed importer + reindex CLI
- SLMTS school config + Telugu-translatable prompts
- Single Docker image deploy

**v1.1:**
- LLM batching for cost reduction
- OSS-LLM fallback (Ollama / llama.cpp) for full data sovereignty
- Auto-derive redaction allowlist from registration data
- CSV/JSON export
- Signal adapter stub → implementation
- Bun `--compile` single-binary retry

**v2:**
- Slack ingestion
- Voice memo ingestion (Whisper)
- RajaRajeshwari (RR) instance deployment
- Webhook output adapter (push decisions to GitHub Projects, Notion, etc.)

---

## Contributing

Sruti is MIT-licensed and welcomes contributions, especially:
- Telugu translation review of coach prompts
- Signal / Telegram adapter implementations
- Embedding accuracy improvements for contradiction detection

Please open an issue before submitting a PR for significant changes.

---

## License

MIT © 2026 SLMTS Automation. See [LICENSE](./LICENSE).
