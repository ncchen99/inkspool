# Inkspool（墨軸）— Inline Document Editor & Iterative AI Revision Spec

> **PM Addendum (Phase 4.5)** — Added per user requirement: every generated HTML record must support (1) direct Word / Claude-Artifact-style inline editing & formatting with **zero AI cost**, and (2) iterative **"Ask AI to revise"（請 AI 持續修改）** via a side conversation drawer, supporting both whole-document and selection-level surgical edits.

---

## 1. User Goals & Principles

1. **Fix typos in 2 seconds for free**: Misheard names, punctuation, wording tweaks, bolding, lists, tables, or adding a photo should never require calling an AI or paying tokens. **Manual editing is 100% free and unlimited.**
2. **Preserve rich visual artifacts**: Unlike flat Markdown editors, Inkspool records contain bespoke inline SVG diagrams, interactive charts, slide viewers, and editorial layouts. Editing prose must **never** corrupt or strip SVG diagrams, animations, or standalone offline HTML structure.
3. **Seamless AI co-editing**: Users can open a `開始對話` / `請 AI 修改` side drawer at any time—or highlight a specific paragraph/diagram and click `✦ 請 AI 修改這段`—to iterate on content, structure, or visuals with Claude.
4. **Safe versioning & instant short-link sync**: Every manual checkpoint and AI revision is versioned (`v1`, `v2`, ...), undoable, restorable, and publishable to the existing `/s/<slug>` short URL in one click.

---

## 2. Direct Inline Editor UX (Word / Claude-Artifact Style)

### 2.1 Top Document Bar
- **Left**: Inline-editable document title + quick save status (`已自動儲存` / `儲存中…` / `有未發布變更`).
- **Right**:
  - `✦ 開始對話` (opens/closes the AI Revision Drawer)
  - `下載` menu (`HTML 離線檔` / `PDF`)
  - `分享` / `更新線上版` (manage `/s/<slug>` short link & OG card)
  - `版本紀錄` (version history drawer)
  - Mode Switcher pill: **`Viewing（檢視）`** ↔ **`Editing（編輯）`**

### 2.2 Secondary Formatting Toolbar (shown in `Editing` mode)
- **Section Jump / TOC Dropdown** (e.g., `討論與建議 ▾` — lists all `h2`/`h3` sections for instant scroll-jump)
- **Typography Style** (`TT ▾`: 內文 / 標題 H1 / H2 / H3 / 引言)
- **Reading Width Toggle** (`↔`: 標準閱讀寬度 / 寬版)
- **Insert Controls**:
  - Insert Table (custom rows × cols, editable cells)
  - Insert Image (upload photo → compressed & embedded cleanly; stored in R2 assets + inlined on offline HTML export)
  - Insert Checklist / Bullet List / Callout Box (`+ ▾`)
- **Undo / Redo** (`⌘Z` / `⇧⌘Z`)

### 2.3 Floating Selection Bubble Menu (appears above selected text in `Editing` mode)
- **`✦ 請 AI 修改`** (opens AI drawer anchored to the selected text & DOM block ID)
- Text Style (`TT ▾`)
- **Bold (`B`)**, *Italic (`I`)*, Underline (`U`), Strikethrough (`S`), Inline Code (`{}`)
- **Color / Highlight Palette** (Inkspool risograph-harmonized ink & highlight swatches)
- List toggle (Bullet / Numbered / Checklist)
- Text Alignment (Left / Center / Right)
- Insert / Edit Hyperlink

### 2.4 Rich-HTML-Safe Editing Architecture
- **Protected Visual Blocks**: Generated HTML assigns stable `data-block-id` attributes to top-level semantic blocks (sections, paragraphs, lists, tables, callouts, SVG figures, slide viewers).
- In `Editing` mode:
  - Textual regions (`h1–h4`, `p`, `li`, `td`, `th`, `blockquote`, `figcaption`, `.takeaway`, `.who`, callouts) are directly editable inside the sandboxed editor bridge (`postMessage` sync with parent React toolbar & floating bubble menu).
  - Visual/interactive widgets (`svg`, `.diagram`, `.deck`, `.chart-widget`) remain `contenteditable="false"` atomic blocks with a clean hover action bar: **`✦ 請 AI 調整圖表`** | **`上移 / 下移`** | **`刪除`**.
- **Sanitization & Persistence**:
  - On save (`PUT /api/records/:id/content`), the server runs strict HTML sanitization (preserving safe editorial tags, inline SVG geometry/animations, and Inkspool CSS classes while stripping any unsafe script injection or event-handler attributes), stores the updated HTML in R2, updates FTS5 search index in D1, and records a revision snapshot.

---

## 3. Iterative AI Revision Studio（請 AI 持續修改）

### 3.1 Side Conversation Drawer (`開始對話`)
- Opens alongside the document (responsive split pane on desktop, bottom sheet on mobile) so the user can see the document update in real time.
- **Two Revision Scopes**:
  1. **Targeted Block / Selection Revision** (`scope: 'block'`): Triggered by highlighting text or clicking `✦ 請 AI 調整圖表` on an SVG/section. Sends the selected `data-block-id` HTML + surrounding context + user instruction to Claude. Returns a surgical block patch → fast, low-cost, preserves all other manual edits.
  2. **Whole-Document Revision** (`scope: 'document'`): Triggered from the main chat input without a selection (e.g., *"補上會後補充：力文也寫了十幾張私人卡"* or *"把第二章改得更精簡，並加上比較表格"*). Returns structured block-level operations (`replace_block`, `insert_after`, `delete_block`) or full updated body HTML, while preserving existing manual edits outside touched blocks.
- **Quick Prompt Chips** (one-click starters):
  - `精簡這段文字` / `修正語氣更自然` / `把這段轉成圖表` / `補上會後補充區塊` / `整理成待辦清單`
- **Before / After Review & One-Click Undo**:
  - Every AI turn appends to the chat timeline with a concise summary of what changed, the exact token cost (e.g. `US$0.018 · ~NT$0.6`), and an **`還原此修改`** button.

### 3.2 Prompt Caching & Transparent Micro-Billing
- **Manual edits**: Always **\$0**.
- **AI revisions**:
  - Use Anthropic Prompt Caching (`cache_control: { type: "ephemeral" }`) on the original transcript + base record so follow-up turns are fast and very cheap.
  - **No extra \$0.10 platform tip on follow-up edits** — charge exact pass-through Claude API token cost only (deducted from wallet if balance exists, or accumulated / paid via Stripe when needed; in `INKSPOOL_MOCK_EXTERNAL=1` mode, return deterministic realistic block/document patches with simulated micro-cost).
  - Pre-send lightweight cost indicator & post-turn exact cost receipt in `cost_events` and `wallet_ledger`.

---

## 4. Database, API & Version History Additions

### 4.1 D1 Migration (`migrations/0002_editor_revisions.sql`)
- `record_revisions`:
  - `id`, `record_id`, `version_number`, `source` (`'initial' | 'manual' | 'ai'`), `summary`, `r2_html_key`, `cost_micro_usd`, `created_at`
- `record_chat_messages`:
  - `id`, `record_id`, `role` (`'user' | 'assistant'`), `scope` (`'document' | 'block'`), `target_block_id`, `selected_text`, `content`, `revision_id`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cost_micro_usd`, `created_at`
- `records` additions (if not already present):
  - `current_version INTEGER DEFAULT 1`
  - `published_version INTEGER` (so UI detects when `current_version > published_version` and offers one-click `更新線上版`)

### 4.2 API Endpoints
- `PUT /api/records/:id/content` — Save manual edits (sanitizes HTML, creates manual revision checkpoint if requested or debounced, updates R2 & FTS5).
- `POST /api/records/:id/assets` — Upload an inline image from the editor toolbar into `assets/<recordId>/...` (validated magic-bytes, size-capped).
- `GET /api/records/:id/revisions` — List version history (`v1`, `v2`, ...).
- `POST /api/records/:id/revisions/:version/restore` — Restore a prior snapshot as the new current version.
- `GET /api/records/:id/chat` — Fetch AI revision conversation history for the record.
- `POST /api/records/:id/chat` — Run an AI revision turn (supports `scope: 'block' | 'document'`, `targetBlockId`, `selectedText`, `instruction`), applies surgical patch, creates new `ai` revision, records exact micro-USD cost, returns updated HTML + assistant summary + cost receipt.
- `POST /api/records/:id/republish` — Republish current version to the existing `/s/<slug>` short link in R2 + refresh KV/OG metadata without changing the URL.

---

## 5. Required Tests (Phase 5)
- **Unit**: Block-ID assignment, surgical block patch applier, HTML sanitizer (preserves safe formatting + inline SVG, strips `<script>`/`onerror`/`javascript:` URLs), AI revision cost calculator with prompt caching.
- **Integration**: `PUT /api/records/:id/content`, `POST /api/records/:id/chat` (both block-scoped & document-scoped in mock mode), revision history list + restore, republish to existing short link, unauthorized edit rejection (403).
- **Playwright E2E**: Open generated record → switch to `Editing` mode → fix a typo directly & apply Bold + Highlight via floating bubble menu → verify save & reload persistence → select a paragraph & click `✦ 請 AI 修改` → submit revision instruction → verify DOM updates + chat history + cost receipt + one-click Undo/Restore!
