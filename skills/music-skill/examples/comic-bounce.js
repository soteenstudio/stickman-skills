// Playful, bouncy bed for comedic stickman scenes (stumbles, reveals, punchlines).
// Run: node pipeline/render.ts examples/comic-bounce.js --out comic.wav

export default {
  bpm: 112,
  duration: 20,

  build({ Tone, transport }) {
    // ---- master chain -----------------------------------------------------
    const limiter = new Tone.Limiter(-1).toDestination();
    const master = new Tone.Gain(0.75).connect(limiter);

    // ---- instruments ------------------------------------------------------
    const marimba = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.002, decay: 0.25, sustain: 0.05, release: 0.4 },
    }).connect(master);
    marimba.volume.value = -10;

    const pluck = new Tone.Synth({
      oscillator: { type: 'sawtooth' },
      envelope: { attack: 0.003, decay: 0.15, sustain: 0.02, release: 0.2 },
    }).connect(new Tone.Filter(900, 'lowpass').connect(master));
    pluck.volume.value = -12;

    const tom = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 4,
      envelope: { attack: 0.001, decay: 0.25, sustain: 0, release: 0.05 },
    }).connect(master);
    tom.volume.value = -10;

    const shaker = new Tone.NoiseSynth({
      noise: { type: 'pink' },
      envelope: { attack: 0.001, decay: 0.05, sustain: 0 },
    }).connect(master);
    shaker.volume.value = -30;

    // ---- pattern ----------------------------------------------------------
    // C - Am - F - G, one bar each. Melody answers in the gaps.
    const chords = [
      ['C4', 'E4', 'G4'],
      ['A3', 'C4', 'E4'],
      ['F3', 'A3', 'C4'],
      ['G3', 'B3', 'D4'],
    ];
    const melody = [
      ['G4', 'E4', 'C4', 'E4', 'G4', null, 'E4', 'G4'],
      ['A4', 'E4', 'C4', 'E4', 'A4', null, 'G4', 'E4'],
      ['F4', 'A4', 'C5', 'A4', 'F4', null, 'E4', 'F4'],
      ['D4', 'G4', 'B4', 'G4', 'D5', null, 'B4', 'G4'],
    ];

    for (let bar = 0; bar < 4; bar++) {
      // Staccato chord stab on beats 1 and the "and" of 2.
      transport.schedule((time) => marimba.triggerAttackRelease(chords[bar], '16n', time), `${bar}:0:0`);
      transport.schedule((time) => marimba.triggerAttackRelease(chords[bar], '16n', time), `${bar}:1:2`);

      // Walking pizzicato bass on beats 1-4.
      const root = chords[bar][0];
      [0, 1, 2, 3].forEach((beat) => {
        transport.schedule((time) => pluck.triggerAttackRelease(root, '16n', time), `${bar}:${beat}:0`);
      });

      // Melody: eighth notes, rests keep it bouncy.
      melody[bar].forEach((note, i) => {
        if (!note) return;
        transport.schedule((time) => marimba.triggerAttackRelease(note, '16n', time), `${bar}:${Math.floor(i / 2)}:${(i % 2) * 2}`);
      });

      // Tom fill at the end of each bar.
      transport.schedule((time) => tom.triggerAttackRelease('G2', '16n', time), `${bar}:3:2`);
      transport.schedule((time) => tom.triggerAttackRelease('C2', '16n', time), `${bar}:3:3`);

      // Shaker eighths.
      for (let i = 0; i < 8; i++) {
        transport.schedule((time) => shaker.triggerAttackRelease('32n', time), `${bar}:${Math.floor(i / 2)}:${(i % 2) * 2}`);
      }
    }

    transport.loop = true;
    transport.loopStart = 0;
    transport.loopEnd = '4m';
  },
};
