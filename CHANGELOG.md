# Changelog

All notable changes to Sruti are documented here.
This project follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [Unreleased]

## [0.1.0] — 2026-05-24

### Added

- **WhatsApp ingestion** via Baileys with multi-file auth state and auto-reconnect
- **Decision classifier** powered by Claude Haiku (≤5s in-thread reply target)
- **In-thread confirm flow** — `👍 / ❌ / 🤔 / 🤫` emoji reaction routing with proposer-disambiguation
- **Coach DM flow** — drafts alternatives, trade-off, and affected parties; 48h timeout → `coach_unconfirmed` auto-commit
- **Causal graph** — `parent_dec_ids`, `sibling_dec_ids`, `contradicts_dec_ids` on every decision row
- **Edge inferrer** — LLM-inferred parent and sibling edges at write time
- **Contradiction detector** — cosine similarity pre-filter + LLM verification; flags in-thread
- **SQLite ledger** — WAL mode, `decision_edges` normalised table, full audit trail, soft-delete / redact
- **Seed importer CLI** (`sruti seed`) — extract decisions from existing markdown/HTML docs
- **Reindex CLI** (`sruti reindex`) — recompute causal graph edges across all decisions
- **Purge CLI** (`sruti purge`) — GDPR-safe removal of decisions and source messages
- **Redaction layer** — regex + adult-name allowlist; scrubs PII before any Anthropic API call
- **Per-school config** — `schools/slmts/` with config, prompts (English + Telugu), taxonomy, redaction YAML
- **Multi-tenant schema** — `school_id` on every row; adapter interface for future Signal/Telegram drop-in
- **Dockerfile** — single Alpine image, Bun 1.1, multi-stage with better-sqlite3 native build
- **GitHub Actions CI** — typecheck + test + Docker build-and-push to GHCR on main
- **Baileys recovery runbook** — `docs/operations/baileys-recovery.md`

---

[Unreleased]: https://github.com/YOUR_ORG/sruti/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/YOUR_ORG/sruti/releases/tag/v0.1.0
