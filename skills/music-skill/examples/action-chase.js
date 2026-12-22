// Upbeat action / chase bed for energetic stickman scenes.
// Run: node pipeline/render.ts examples/action-chase.js --out action.wav

export default {
  bpm: 132,
  duration: 24,

  build({ Tone, transport }) {
    // ---- master chain -----------------------------------------------------
    const limiter = new Tone.Limiter(-1).toDestination();
    const master = new Tone.Gain(0.8).connect(limiter);

    // ---- drums ------------------------------------------------------------
    const kick = new Tone.MembraneSynth({
      pitchDecay: 0.03,
      octaves: 6,
      envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.1 },
    }).connect(master);
    kick.volume.value = -6;

    const snare = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.12, sustain: 0 },
    }).connect(master);
    snare.volume.value = -18;

    const hat = new Tone.NoiseSynth({
      noise: { type: 'white' },
      envelope: { attack: 0.001, decay: 0.03, sustain: 0 },
    }).connect(new Tone.Filter(8000, 'highpass').connect(master));
    hat.volume.value = -26;

    // ---- bass & lead ------------------------------------------------------
    const bass = new Tone.MonoSynth({
      oscillator: { type: 'square' },
      envelope: { attack: 0.005, decay: 0.2, sustain: 0.3, release: 0.1 },
      filterEnvelope: { attack: 0.001, decay: 0.15, sustain: 0.2, release: 0.1, baseFrequency: 80, octaves: 3 },
    }).connect(master);
    bass.volume.value = -12;

    const lead = new Tone.Synth({
      oscillator: { type: 'sawtooth' },
      envelope: { attack: 0.01, decay: 0.1, sustain: 0.3, release: 0.2 },
    }).connect(master);
    lead.volume.value = -20;

    // ---- pattern ----------------------------------------------------------
    // A minor drive: Am - F - C - G, one bar each, 4-bar loop.
    const roots = ['A1', 'F1', 'C2', 'G1'];
    const bassNotes = ['A2', 'A2', 'C3', 'A2', 'F2', 'F2', 'A2', 'F2', 'C3', 'C3', 'E3', 'C3', 'G2', 'G2', 'B2', 'G2'];
    const leadNotes = ['A4', 'C5', 'E5', 'D5', 'F4', 'A4', 'C5', 'A4', 'C5', 'E5', 'G5', 'E5', 'B4', 'D5', 'G5', 'D5'];

    for (let bar = 0; bar < 4; bar++) {
      // Kick on 1 & 3, snare on 2 & 4, hats on eighths.
      for (let beat = 0; beat < 4; beat++) {
        transport.schedule((time) => kick.triggerAttackRelease(roots[bar], '8n', time), `${bar}:${beat}:0`);
        if (beat % 2 === 1) transport.schedule((time) => snare.triggerAttackRelease('16n', time), `${bar}:${beat}:0`);
        transport.schedule((time) => hat.triggerAttackRelease('32n', time), `${bar}:${beat}:0`);
        transport.schedule((time) => hat.triggerAttackRelease('32n', time), `${bar}:${beat}:2`);
      }
      // Eighth-note bass and a short lead answer.
      for (let eighth = 0; eighth < 8; eighth++) {
        const at = `${bar}:${Math.floor(eighth / 2)}:${(eighth % 2) * 2}`;
        transport.schedule((time) => bass.triggerAttackRelease(bassNotes[bar * 4 + Math.floor(eighth / 2)], '16n', time), at);
      }
      transport.schedule((time) => lead.triggerAttackRelease(leadNotes[bar * 4], '8n', time), `${bar}:0:2`);
      transport.schedule((time) => lead.triggerAttackRelease(leadNotes[bar * 4 + 2], '8n', time), `${bar}:2:2`);
    }

    // ---- riser every 4 bars ----------------------------------------------
    const riser = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 1.5, decay: 0.01, sustain: 0.2, release: 0.2 },
    }).connect(master);
    riser.volume.value = -26;
    transport.schedule((time) => riser.triggerAttackRelease('2n', time, 0.8), '3m');

    transport.loop = true;
    transport.loopStart = 0;
    transport.loopEnd = '4m';
  },
};
