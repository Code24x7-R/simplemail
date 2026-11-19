/**
 * A short, generated two-note chime. No audio asset ships with the app and no
 * network is involved. The AudioContext is created lazily and reused.
 */
let context: AudioContext | null = null

function audioContext(): AudioContext | null {
  try {
    const ctor =
      globalThis.AudioContext ??
      (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext
    if (!ctor) return null
    if (!context || context.state === 'closed') context = new ctor()
    return context
  } catch {
    return null
  }
}

export function playNewMailChime(): void {
  const audio = audioContext()
  if (!audio) return
  if (audio.state === 'suspended') {
    void audio.resume().catch(() => {
      /* audio is optional */
    })
  }
  try {
    const start = audio.currentTime + 0.02
    const master = audio.createGain()
    master.gain.setValueAtTime(0.18, start)
    master.connect(audio.destination)
    const notes = [
      { frequency: 880, offset: 0, duration: 0.16 },
      { frequency: 1318.51, offset: 0.13, duration: 0.28 }
    ]
    for (const note of notes) {
      const at = start + note.offset
      const oscillator = audio.createOscillator()
      const envelope = audio.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.setValueAtTime(note.frequency, at)
      envelope.gain.setValueAtTime(0.0001, at)
      envelope.gain.exponentialRampToValueAtTime(1, at + 0.015)
      envelope.gain.exponentialRampToValueAtTime(0.0001, at + note.duration)
      oscillator.connect(envelope)
      envelope.connect(master)
      oscillator.start(at)
      oscillator.stop(at + note.duration + 0.02)
    }
  } catch {
    /* audio output may be unavailable */
  }
}
