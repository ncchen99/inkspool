# Inkspool（墨軸）— Audio Enhancement & Noise Reduction Spec

> **PM Addendum (Phase 4.6 / Integrated into Studio Upload Pipeline)** — Added per user feedback: smartphone recordings frequently suffer from very low volume, distant speakers, and heavy ambient noise (AC hum, café chatter, table rumble). Inkspool must automatically condition audio before transcription to materially improve Dual-STT accuracy.

---

## 1. Goals & UX

- **Automatic by default, transparent to the user**: When a user drops an audio file, Inkspool quickly inspects its loudness/noise profile and shows a subtle **Audio Health indicator** on the file pill (e.g., `已啟用人聲增強與降噪` or `音量偏低 (-32 dBFS) · 將自動增益並降噪`).
- **Toggleable in「更多選項」**: Users can turn off `人聲增強與降噪` if they are uploading already-mastered studio/podcast audio.
- **Zero extra server cost & smaller uploads**: Conditioning runs client-side before upload (with chunked/memory-safe handling and automatic graceful fallback for huge files), also shrinking noisy stereo phone recordings into clean 16 kHz mono speech audio so uploads are faster.

---

## 2. Signal Processing Pipeline (`src/lib/audioEnhance.ts`)

Using Web Audio API (`OfflineAudioContext`) / pure DSP typed-array passes (unit-testable in Node/Vitest without needing a real browser!):

1. **Quick Audio Diagnostics** (runs on first/middle/last sample windows):
   - Measures peak dBFS, RMS loudness (dBFS), estimated noise floor (10th-percentile frame energy), and clipping ratio.
   - Surfaces a friendly status (`音量正常` / `音量偏低，建議增強` / `背景雜音較高，已啟用降噪`).
2. **Speech Conditioning Chain** (pure Float32 PCM DSP module in `shared/audioDsp.ts` so both unit tests and browser Web Worker/OfflineAudioContext share the exact same tested math!):
   - **DC Offset Removal** + **High-Pass Filter (`85 Hz`, 2nd-order Butterworth)** — strips air-conditioner rumble, wind, and table bumps.
   - **High-Shelf / Low-Pass (`7600 Hz`)** — removes high-frequency mic hiss while keeping all speech formants and sibilants intact.
   - **Speech Presence Lift (`2800 Hz`, gentle `+2.5 dB` peaking EQ)** — improves consonant clarity for distant phone mics.
   - **Adaptive Spectral / Frame Noise Gate & Floor Attenuation** — tracks quiet-frame noise floor and gently attenuates steady background noise by `8–12 dB` during non-speech pauses (smooth attack/release so speech onset is never clipped!).
   - **Dynamic Range Compression + Loudness Normalization** — compresses loud-vs-quiet speaker disparities (crucial when one speaker sits near the phone and another across the table!) and normalizes output to `-16 dBFS` RMS with a `-1 dBFS` soft-clip brickwall limiter.
   - **Mono Downmix & Resample to 16 kHz** (16-bit PCM WAV or compact WebM/Opus if supported; WAV 16 kHz mono is universally accepted by Soniox, Gemini, and Deepgram and only ~1.9 MB/min).
3. **Memory & Long-Recording Safety**:
   - If the decoded audio exceeds the safe browser memory threshold (e.g. > 90 min single uncompressed decode), process in overlapping windows or gracefully skip client enhancement with a clear UI note (`檔案較長，直接以原檔送出轉錄`) so uploads NEVER crash or hang!

---

## 3. Required Tests & Live E2E Verification

- **Unit Tests (`tests/unit/audioDsp.test.ts`)**:
  - Quiet speech fixture (`-36 dBFS`) → boosted to target loudness (~`-16 dBFS`) with zero clipping (`peak <= -1 dBFS`).
  - Low-frequency hum (`50 Hz` sine) + speech (`1000 Hz` sine) → `50 Hz` hum attenuated by >15 dB while `1000 Hz` speech preserved.
  - Quiet speaker + loud speaker fixture → dynamic range compressed so quiet speaker gain rises without clipping loud speaker.
  - Noise-floor attenuation reduces steady background hiss in silent intervals without chopping speech attack.
- **Real Audio E2E Test (Phase 5/6)**:
  - Test the end-to-end flow with the user's real phone recording (located during PM discovery) as well as mock-mode Playwright E2E tests.
