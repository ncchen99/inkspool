import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LazyMotion } from "motion/react";
import motionFeatures from "../../src/lib/motionFeatures";
import { I18nProvider, loadLocale } from "../../src/lib/i18n";
import { RouterProvider } from "../../src/lib/router";
import { SessionProvider } from "../../src/lib/session";
import { ToastProvider } from "../../src/components/ui";
import { Studio } from "../../src/pages/Studio";
import {
  canStorePendingBlob,
  clearAiDraft,
  clearAllPendingFiles,
  clearLoginOtpDraft,
  clearStudioDraftMeta,
  deletePendingFile,
  DRAFT_TTL_MS,
  IDB_MAX_FILE_BYTES,
  IDB_MAX_TOTAL_BYTES,
  IDB_MIN_HEADROOM_BYTES,
  listPendingFiles,
  LOGIN_OTP_TTL_MS,
  readAiDraft,
  readLoginOtpDraft,
  readStudioDraftMeta,
  savePendingFile,
  STUDIO_DRAFT_KEY,
  updatePendingFile,
  writeAiDraft,
  writeLoginOtpDraft,
  writeStudioDraftMeta,
  type PendingFileRecord,
} from "../../src/lib/draftStore";
import type { DraftResponse, MeDTO } from "../../shared/types";

/** Minimal synchronous-callback in-memory IndexedDB mock for jsdom unit tests. */
function createMockIndexedDB(opts: { failOpen?: boolean; quotaErrorOnPut?: boolean } = {}) {
  const stores = new Map<string, Map<string, unknown>>();
  const req = <T,>(run: () => T) => {
    const r: { result?: T; error?: Error; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
      try {
        r.result = run();
        r.onsuccess?.();
      } catch (e) {
        r.error = e as Error;
        r.onerror?.();
      }
    });
    return r;
  };
  return {
    open(name: string) {
      const openReq: {
        result?: unknown;
        error?: Error;
        onupgradeneeded?: () => void;
        onsuccess?: () => void;
        onerror?: () => void;
      } = {};
      queueMicrotask(() => {
        if (opts.failOpen) {
          openReq.error = new Error("SecurityError");
          openReq.onerror?.();
          return;
        }
        const dbStores = stores.get(name) ?? (stores.set(name, new Map()), stores.get(name)!);
        const db = {
          objectStoreNames: { contains: (s: string) => dbStores.has(s) },
          createObjectStore: (s: string) => {
            if (!dbStores.has(s)) dbStores.set(s, new Map());
          },
          close: () => undefined,
          transaction: (storeName: string) => {
            const map = (dbStores.get(storeName) as Map<string, unknown>) ?? new Map<string, unknown>();
            dbStores.set(storeName, map);
            const tx: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; error?: Error; objectStore: () => unknown } = {
              objectStore: () => ({
                getAll: () => req(() => [...map.values()]),
                put: (val: { key: string }) => {
                  if (opts.quotaErrorOnPut) {
                    const err = new Error("Quota exceeded");
                    err.name = "QuotaExceededError";
                    tx.error = err;
                    setTimeout(() => tx.onerror?.(), 0);
                    return {};
                  }
                  map.set(val.key, val);
                  return req(() => val.key);
                },
                delete: (k: string) => {
                  map.delete(k);
                  return req(() => undefined);
                },
                clear: () => {
                  map.clear();
                  return req(() => undefined);
                },
              }),
            };
            setTimeout(() => {
              if (!tx.error) tx.oncomplete?.();
            }, 0);
            return tx;
          },
        };
        openReq.result = db;
        openReq.onupgradeneeded?.();
        openReq.onsuccess?.();
      });
      return openReq;
    },
  };
}

function samplePending(overrides: Partial<PendingFileRecord> = {}): PendingFileRecord {
  const now = Date.now();
  return {
    key: "k1",
    jobId: null,
    uploadId: null,
    name: "voice.m4a",
    kind: "audio",
    size: 128,
    durationMs: 5000,
    parts: [],
    preprocessed: false,
    blob: new Blob([new Uint8Array(128)], { type: "audio/mp4" }),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("draftStore localStorage & IndexedDB helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("indexedDB", createMockIndexedDB());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("persists, expires, and degrades gracefully on localStorage metadata", () => {
    const now = 1_700_000_000_000;
    expect(writeStudioDraftMeta({ jobId: "job_1", mode: "editorial", byoai: false, craftLevel: "clean", notes: "備註", updatedAt: now })).toBe(true);
    expect(readStudioDraftMeta(now + 1000)).toEqual({ jobId: "job_1", mode: "editorial", byoai: false, craftLevel: "clean", notes: "備註", updatedAt: now });

    // Expired after 24h TTL
    expect(readStudioDraftMeta(now + DRAFT_TTL_MS + 1)).toBeNull();
    expect(localStorage.getItem(STUDIO_DRAFT_KEY)).toBeNull();

    // Corrupted JSON is cleaned up safely
    localStorage.setItem(STUDIO_DRAFT_KEY, "{not-json");
    expect(readStudioDraftMeta(now)).toBeNull();

    // Private mode / blocked localStorage never throws
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(writeStudioDraftMeta({ jobId: null, mode: "editorial", byoai: false, craftLevel: "crafted", notes: "x", updatedAt: now })).toBe(false);
    clearStudioDraftMeta();
  });

  it("persists AI draft text and 15-minute Login OTP state", () => {
    const now = 1_700_000_000_000;
    writeAiDraft("rec_1", "把第二段精簡一點", now);
    expect(readAiDraft("rec_1", now + 1000)).toBe("把第二段精簡一點");
    clearAiDraft("rec_1");
    expect(readAiDraft("rec_1", now + 1000)).toBe("");

    writeLoginOtpDraft("user@gmail.com", "/library", now);
    expect(readLoginOtpDraft(now + 60_000)).toEqual({ email: "user@gmail.com", redirect: "/library", sentAt: now });
    expect(readLoginOtpDraft(now + LOGIN_OTP_TTL_MS + 1)).toBeNull();
    writeLoginOtpDraft("user@gmail.com", "/library", now);
    clearLoginOtpDraft();
    expect(readLoginOtpDraft(now + 1000)).toBeNull();
  });

  it("enforces file size caps and storage quota headroom", async () => {
    expect(await canStorePendingBlob(IDB_MAX_FILE_BYTES + 1, 0)).toEqual({ ok: false, reason: "too_large" });
    expect(await canStorePendingBlob(10 * 1024 * 1024, IDB_MAX_TOTAL_BYTES)).toEqual({ ok: false, reason: "too_large" });
    expect(
      await canStorePendingBlob(10 * 1024 * 1024, 0, {
        estimate: async () => ({ quota: 100 * 1024 * 1024, usage: 100 * 1024 * 1024 - IDB_MIN_HEADROOM_BYTES }),
      }),
    ).toEqual({ ok: false, reason: "quota" });
    expect(
      await canStorePendingBlob(10 * 1024 * 1024, 0, {
        estimate: async () => ({ quota: 500 * 1024 * 1024, usage: 50 * 1024 * 1024 }),
      }),
    ).toEqual({ ok: true });
  });

  it("saves, updates, deletes, prunes TTL, and clears IndexedDB pending files", async () => {
    const t0 = 1_700_000_000_000;
    const saved = await savePendingFile(samplePending({ key: "f1", createdAt: t0, updatedAt: t0 }), {}, t0);
    expect(saved).toEqual({ saved: true });
    expect(await updatePendingFile("f1", { jobId: "job_a", uploadId: "up_1", parts: [{ n: 1, etag: '"e1"' }], preprocessed: true }, {}, t0 + 1000)).toBe(true);

    const list = await listPendingFiles(t0 + 2000);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: "f1", jobId: "job_a", uploadId: "up_1", parts: [{ n: 1, etag: '"e1"' }], preprocessed: true });

    // Immediate delete removes the blob
    await deletePendingFile("f1");
    expect(await listPendingFiles(t0 + 3000)).toEqual([]);

    // Expired records (> 24h) are pruned on list
    await savePendingFile(samplePending({ key: "old", createdAt: t0, updatedAt: t0 }), {}, t0);
    expect(await listPendingFiles(t0 + DRAFT_TTL_MS + 10)).toEqual([]);

    // Clear all removes everything
    await savePendingFile(samplePending({ key: "f2", createdAt: t0, updatedAt: t0 }), {}, t0);
    await clearAllPendingFiles();
    expect(await listPendingFiles(t0 + 1000)).toEqual([]);
  });

  it("degrades gracefully when IndexedDB is unavailable, blocked, or throws QuotaExceededError", async () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(await savePendingFile(samplePending())).toEqual({ saved: false, reason: "unavailable" });
    expect(await listPendingFiles()).toEqual([]);

    vi.stubGlobal("indexedDB", createMockIndexedDB({ failOpen: true }));
    expect(await savePendingFile(samplePending())).toEqual({ saved: false, reason: "error" });
    expect(await listPendingFiles()).toEqual([]);

    vi.stubGlobal("indexedDB", createMockIndexedDB({ quotaErrorOnPut: true }));
    expect(await savePendingFile(samplePending())).toEqual({ saved: false, reason: "quota" });
  });
});

describe("Studio draft recovery UI", () => {
  const mePayload: MeDTO = {
    user: null,
    guest: { id: "g_testguestaaaaaaaaaaa" },
    csrf: "csrf-token",
    mock: true,
    features: { google: false, stripe: false, secondary: "gemini" },
    usdTwdRate: 32,
    activeJobs: [],
  };

  beforeEach(async () => {
    await loadLocale("zh-TW");
    localStorage.clear();
    vi.stubGlobal("indexedDB", createMockIndexedDB());
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    // jsdom <dialog> polyfill
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  function renderStudio() {
    return render(
      <I18nProvider initial="zh-TW">
        <RouterProvider>
          <SessionProvider>
            <ToastProvider>
              <LazyMotion features={motionFeatures} strict>
                <Studio />
              </LazyMotion>
            </ToastProvider>
          </SessionProvider>
        </RouterProvider>
      </I18nProvider>,
    );
  }

  it("restores draft directly, filters slide_image/deleted, handles expired audio & interrupted uploads, flushes on pagehide, and discards cleanly", async () => {
    const now = Date.now();
    const calls: { url: string; method: string; keepalive?: boolean; body?: string }[] = [];
    const draftPayload: DraftResponse = {
      draft: {
        id: "job_draft12345678901234",
        mode: "editorial",
        byoai: false,
        status: "draft",
        progress: 0,
        stageDetail: null,
        errorCode: null,
        errorMessage: null,
        options: { depth: "standard", chartDensity: "balanced", attachTranscript: true, useSlides: true, language: "zh-TW", host: false, enhanceAudio: true, craftLevel: "clean" },
        context: { title: "", speakers: "", terms: "", notes: "伺服器上的備註" },
        audioDurationMs: 0,
        quote: null,
        receipt: null,
        paymentMethod: null,
        paymentStatus: "unpaid",
        recordId: null,
        audioDeletedAt: null,
        uploads: [
          { id: "up_swept_audioaaaaaaaa", kind: "audio", filename: "expired.m4a", sizeBytes: 1000, contentType: "audio/mp4", status: "deleted", durationMs: 60000 },
          { id: "up_pdf_doneaaaaaaaaaaa", kind: "slides", filename: "deck.pdf", sizeBytes: 5000, contentType: "application/pdf", status: "complete", durationMs: null },
          { id: "up_pdf_p1aaaaaaaaaaaaa", kind: "slide_image", filename: "deck-p01.webp", sizeBytes: 500, contentType: "image/webp", status: "complete", durationMs: null },
          { id: "up_interruptedaaaaaaaa", kind: "photo", filename: "half.jpg", sizeBytes: 2000, contentType: "image/jpeg", status: "uploading", durationMs: null },
        ],
        events: [],
        secondary: "gemini",
        createdAt: now - 10_000,
        updatedAt: now - 5_000,
        completedAt: null,
      },
      quote: null,
      audioExpired: true,
    };

    // Newer localStorage note overrides slightly older server note
    writeStudioDraftMeta({
      jobId: draftPayload.draft!.id,
      mode: "editorial",
      byoai: false,
      craftLevel: "clean",
      notes: "剛打完的新備註",
      updatedAt: now - 1_000,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        calls.push({ url, method, keepalive: init?.keepalive, body: typeof init?.body === "string" ? init.body : undefined });
        if (url === "/api/me") return new Response(JSON.stringify(mePayload), { status: 200 });
        if (url === "/api/jobs/draft") return new Response(JSON.stringify(draftPayload), { status: 200 });
        if (url.startsWith("/api/uploads/") && method === "DELETE") return new Response(JSON.stringify({ ok: true }), { status: 200 });
        if (url.endsWith("/cancel") && method === "POST") return new Response(JSON.stringify({ ok: true }), { status: 200 });
        if (url.endsWith("/quote")) return new Response(JSON.stringify({ quote: null }), { status: 200 });
        if (url.startsWith("/api/jobs/") && method === "PATCH") return new Response(JSON.stringify(draftPayload.draft), { status: 200 });
        return new Response("{}", { status: 200 });
      }),
    );

    renderStudio();

    // Restores directly into working view with banner, audio-expired alert, and interrupted alert
    await expect(screen.findByTestId("draft-banner")).resolves.toBeTruthy();
    expect(screen.getByTestId("audio-expired-alert")).toBeTruthy();
    expect(screen.getByTestId("interrupted-uploads-alert")).toBeTruthy();
    expect((screen.getByTestId("studio-note") as HTMLInputElement).value).toBe("剛打完的新備註");

    // Only deck.pdf + half.jpg are shown (deleted audio & slide_image are hidden)
    const rows = screen.getAllByTestId("file-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("deck.pdf");
    expect(rows[1]!.textContent).toContain("half.jpg");

    // Editing notes and firing pagehide flushes immediately with keepalive: true
    fireEvent.change(screen.getByTestId("studio-note"), { target: { value: "臨走前最後一句" } });
    window.dispatchEvent(new Event("pagehide"));
    expect(calls.some((c) => c.method === "PATCH" && c.url === `/api/jobs/${draftPayload.draft!.id}` && c.keepalive === true && c.body?.includes("臨走前最後一句"))).toBe(true);

    // Clear interrupted uploads button removes the stuck uploading row
    fireEvent.click(screen.getByTestId("clear-interrupted"));
    await waitFor(() => expect(screen.queryByTestId("interrupted-uploads-alert")).toBeNull());
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/uploads/up_interruptedaaaaaaaa")).toBe(true);

    // Discard draft opens Confirm modal, cancels job on server, clears localStorage, and returns to home drop view
    fireEvent.click(screen.getByTestId("discard-draft"));
    const confirmBtns = screen.getAllByRole("button", { name: "清除重來" });
    fireEvent.click(confirmBtns[confirmBtns.length - 1]!);
    await waitFor(() => expect(screen.getByTestId("drop-pill")).toBeTruthy());
    expect(calls.some((c) => c.method === "POST" && c.url === `/api/jobs/${draftPayload.draft!.id}/cancel`)).toBe(true);
    expect(readStudioDraftMeta()).toBeNull();
  });

  it("auto-resumes an interrupted upload from IndexedDB and deletes the local blob immediately after completion", async () => {
    const now = Date.now();
    const blob = new Blob([new Uint8Array(64)], { type: "image/webp" });
    await savePendingFile(
      samplePending({
        key: "pending-photo-1",
        jobId: "job_resume1234567890123",
        uploadId: "up_resume12345678901234",
        name: "board.webp",
        kind: "photo",
        size: 64,
        parts: [{ n: 1, etag: '"e1"' }],
        preprocessed: true,
        blob,
        createdAt: now - 5_000,
        updatedAt: now - 5_000,
      }),
      {},
      now,
    );

    const draftPayload: DraftResponse = {
      draft: {
        id: "job_resume1234567890123",
        mode: "editorial",
        byoai: false,
        status: "draft",
        progress: 0,
        stageDetail: null,
        errorCode: null,
        errorMessage: null,
        options: { depth: "standard", chartDensity: "balanced", attachTranscript: true, useSlides: true, language: "zh-TW", host: false, enhanceAudio: true, craftLevel: "crafted" },
        context: { title: "", speakers: "", terms: "", notes: "" },
        audioDurationMs: 0,
        quote: null,
        receipt: null,
        paymentMethod: null,
        paymentStatus: "unpaid",
        recordId: null,
        audioDeletedAt: null,
        uploads: [{ id: "up_resume12345678901234", kind: "photo", filename: "board.webp", sizeBytes: 64, contentType: "image/webp", status: "uploading", durationMs: null }],
        events: [],
        secondary: "gemini",
        createdAt: now - 5_000,
        updatedAt: now - 5_000,
        completedAt: null,
      },
      quote: null,
      audioExpired: false,
    };

    const resumeCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        resumeCalls.push(url);
        if (url === "/api/me") return new Response(JSON.stringify(mePayload), { status: 200 });
        if (url === "/api/jobs/draft") return new Response(JSON.stringify(draftPayload), { status: 200 });
        if (url === "/api/uploads/up_resume12345678901234/resume") {
          return new Response(
            JSON.stringify({
              uploadId: "up_resume12345678901234",
              partSize: 64,
              partCount: 1,
              direct: false,
              completedParts: [{ n: 1, etag: '"e1"' }],
              parts: [],
            }),
            { status: 200 },
          );
        }
        if (url === "/api/uploads/up_resume12345678901234/complete") {
          return new Response(
            JSON.stringify({
              upload: { id: "up_resume12345678901234", kind: "photo", filename: "board.webp", sizeBytes: 64, contentType: "image/webp", status: "complete", durationMs: null },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/quote")) return new Response(JSON.stringify({ quote: null }), { status: 200 });
        return new Response("{}", { status: 200 });
      }),
    );

    renderStudio();

    await expect(screen.findByTestId("draft-banner")).resolves.toBeTruthy();
    await waitFor(() => {
      const row = screen.getByTestId("file-row");
      expect(row.className).toContain("is-done");
    });
    expect(resumeCalls).toContain("/api/uploads/up_resume12345678901234/resume");
    expect(resumeCalls).toContain("/api/uploads/up_resume12345678901234/complete");
    // Privacy & space guarantee: local IDB blob is deleted immediately upon completion
    await waitFor(async () => expect(await listPendingFiles()).toEqual([]));
  });
});
