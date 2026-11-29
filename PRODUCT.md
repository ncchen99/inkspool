# Inkspool（墨軸）— Product Context

> Derived from `PM_BRIEF.md` (authoritative). The Impeccable init interview could not run in this
> non-interactive session, so every line below is either quoted from the brief or marked **(inferred)**.

## What it is
A web studio that turns long recordings (1–4+ h meetings, talks, study groups) plus optional slides and
photos into a crafted, self-contained HTML record: 30-second TL;DR, topic-grouped chapters, grounded
diagrams, decisions, action items and an honest "沒把握的地方" section.

## Who uses it
- **First-timers / guests** who just dropped a recording and want something shareable. No sign-up.
- **Organisers of recurring groups** (讀書會, co-founder meetings, community events) who keep a library
  of records in folders and share short links. **(inferred from the folder examples 「科技讀書會」「共振會議」)**
- **Power users** who already pay for Claude/ChatGPT and want only the verified transcript pack (BYOAI).

## Use scene **(inferred)**
At a desk, in daylight, the day after the event, often on a laptop; sharing happens from a phone in a
group chat. Hence light "archival paper" is the default theme and dark mode is offered, not imposed.
375 px mobile must work with zero horizontal overflow.

## Promises the UI must keep visible
1. Your records belong to you: standalone offline HTML, Export-All ZIP, no lock-in.
2. Pay only for what you use: itemised pass-through cost + USD 0.10 tip. No subscription, no renewals.
3. Effortless by default: drop files → pick one of 3 cards → go. Options live behind 「更多選項」.
4. Privacy-first: raw audio deleted right after transcription, deletion timestamp shown.

## Voice
Plain, warm Taiwan Traditional Chinese (English secondary). No jargon on the primary path
(no "STT", "token", "diarization" in primary copy; they appear only in receipts and advanced options).

## Surfaces & modes
| Surface | Mode |
|---|---|
| Landing + Creation Studio (`/`) | Persuade above the fold, Operate once files are dropped |
| Job progress (`/jobs/:id`) | Operate |
| Record viewer (`/records/:id`) | Read (the generated record) inside Operate chrome |
| Library, wallet, ledger (`/library`, `/wallet`) | Operate |
| Hosted share page (`/s/:slug`) | Read (generated HTML, sandboxed) |
