// Calm, warm background bed - narration-friendly story / explainer videos.
// Run: node pipeline/render.ts examples/calm-loop.js --out calm.wav

export default {
  bpm: 84,
  duration: 30,

  build({ Tone, transport, hits }) {
    // ---- master chain -----------------------------------------------------
    const limiter = new Tone.Limiter(-1).toDestination();
    const reverb = new Tone.Freeverb({ roomSize: 0.7, dampening: 3000, wet: 0.22 }).connect(limiter);
    const master = new Tone.Gain(0.7).connect(reverb);

    // ---- instruments ------------------------------------------------------
    const pad = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'sine' },
      envelope: { attack: 1.2, decay: 0.4, sustain: 0.7, release: 2.5 },
    }).connect(master);
    pad.volume.value = -14;

    const piano = new Tone.Synth({
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.005, decay: 0.5, sustain: 0.2, release: 1.2 },
    }).connect(master);
    piano.volume.value = -13;

    const bass = new Tone.MonoSynth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.02, decay: 0.3, sustain: 0.4, release: 0.6 },
      filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 0.2, release: 0.5, baseFrequency: 120, octaves: 2 },
    }).connect(master);
    bass.volume.value = -16;

    // ---- harmony (C major, dreamy loop) ----------------------------------
    const chords = [
      ['C3', 'E3', 'G3'],
      ['A2', 'C3', 'E3'],
      ['F2', 'A2', 'C3'],
      ['G2', 'B2', 'D3'],
    ];
    const arp = ['C5', 'E5', 'G5', 'E5', 'A4', 'C5', 'E5', 'C5', 'F4', 'A4', 'C5', 'A4', 'G4', 'B4', 'D5', 'B4'];

    // One chord per bar, 4 bars per cycle.
    chords.forEach((chord, i) => transport.schedule((time) => {
      pad.triggerAttackRelease(chord, '2m', time);
      bass.triggerAttackRelease(chord[0] + '1', '2m', time);
    }, `${i}m`));

    // Gentle arpeggio, one note every half beat.
    for (let i = 0; i < 16; i++) {
      transport.schedule((time) => {
        piano.triggerAttackRelease(arp[i], '8n', time);
      }, `${i * 0.5}n`);
    }

    // Soft shaker for pulse (noise burst, very quiet).
    const shaker = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.002, decay: 0.06, sustain: 0 },
    }).connect(master);
    shaker.volume.value = -28;
    for (let i = 0; i < 32; i++) {
      transport.schedule((time) => shaker.triggerAttackRelease('32n', time), `${i * 0.5}n`);
    }

    // Repeat the 4-bar cycle for the whole duration.
    transport.loop = true;
    transport.loopStart = 0;
    transport.loopEnd = '4m';

    // Accent every scene cut (hits come from --hits-from timeline.json).
    const bell = new Tone.Synth({
      oscillator: { type: 'sine' },
      envelope: { attack: 0.002, decay: 0.8, sustain: 0, release: 1.5 },
    }).connect(reverb);
    bell.volume.value = -24;
    for (const t of hits) {
      transport.schedule((time) => bell.triggerAttackRelease('G5', '4n', time), t);
    }
  },
};
