'use client';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Bunyikan alarm peringatan (3 nada tegas) via Web Audio API.
 */
export function playWarningBeep(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const tones = [
    { start: 0, dur: 0.16, freq: 880 },
    { start: 0.2, dur: 0.16, freq: 660 },
    { start: 0.4, dur: 0.28, freq: 520 },
  ];

  for (const t of tones) {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(t.freq, now + t.start);

      gain.gain.setValueAtTime(0.001, now + t.start);
      gain.gain.exponentialRampToValueAtTime(0.22, now + t.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + t.start + t.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + t.start);
      osc.stop(now + t.start + t.dur + 0.02);
    } catch {
      // Abaikan jika browser memblokir autoplay audio
    }
  }
}

/**
 * Bunyikan nada sukses lembut saat semua data sudah benar / siap simpan.
 */
export function playSuccessChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const notes = [
    { start: 0, dur: 0.12, freq: 587.33 }, // D5
    { start: 0.13, dur: 0.2, freq: 880 }, // A5
  ];

  for (const n of notes) {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);

      gain.gain.setValueAtTime(0.001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(0.16, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    } catch {
      // Abaikan jika audio tidak tersedia
    }
  }
}

let pendingSpeakTimer: number | null = null;

/**
 * Hentikan suara bicara yang sedang aktif maupun yang baru dijadwalkan.
 */
export function stopVoiceAlert(): void {
  if (typeof window === 'undefined') return;
  if (pendingSpeakTimer !== null) {
    window.clearTimeout(pendingSpeakTimer);
    pendingSpeakTimer = null;
  }
  if (!('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Abaikan
  }
}

/**
 * Putar peringatan suara lengkap: alarm beep + suara bicara Bahasa Indonesia (TTS).
 */
export function playRejectionVoiceAlert(
  message: string,
  options?: { muted?: boolean }
): void {
  if (options?.muted) return;
  stopVoiceAlert();
  playWarningBeep();

  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

  try {
    const synth = window.speechSynthesis;

    const speakNow = () => {
      pendingSpeakTimer = null;
      const utter = new SpeechSynthesisUtterance(message);
      utter.lang = 'id-ID';
      utter.rate = 1.02;
      utter.pitch = 1.0;
      utter.volume = 1.0;

      const voices = synth.getVoices();
      const idVoice =
        voices.find((v) => v.lang.toLowerCase().startsWith('id')) ||
        voices.find((v) => v.name.toLowerCase().includes('indonesia'));
      if (idVoice) {
        utter.voice = idVoice;
      }

      synth.speak(utter);
    };

    // Beri jeda singkat agar alarm beep terdengar jelas terlebih dahulu
    pendingSpeakTimer = window.setTimeout(speakNow, 680);
  } catch {
    // Fallback sudah tertutup oleh playWarningBeep()
  }
}
