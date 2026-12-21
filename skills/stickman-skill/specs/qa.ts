#!/usr/bin/env node
/**
 * Pure quality-gate tests (no browser, no ffmpeg):
 *   - glossary matching (canonical / alias / hazard)
 *   - script proofreading and script-vs-ASR drift
 *   - caption timing sync and text drift
 *   - storyboard continuity / style guide / curation
 *   - camera fit + pacing + framing audit
 *   - spatial grounding audit
 *
 *   node specs/qa.ts
 */

import { isMain, launchBrowser, SKILL_ROOT, startServer } from '../pipeline/shared.ts';
import { loadGlossary, matchPhrases, tokens } from '../pipeline/glossary.ts';
import { auditText, compareScript } from '../pipeline/scriptqc.ts';
import { auditCaptions, syncCaptions } from '../pipeline/captions.ts';
import { auditStoryboard } from '../pipeline/storyqc.ts';
import { makeCaptions } from '../pipeline/cue.ts';

const results: Array<{ name: string; ok: boolean; error?: string }> = [];

function test(name: string, fn: () => void): void {
  try { fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, error: String((e as Error)?.message ?? e) }); }
}

function expect(cond: unknown, message: string): void {
  if (!cond) throw new Error(message);
}

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean).map((t) => ({ text: t }));

export async function runQa(opts: { engine?: boolean } = {}): Promise<any> {
  results.length = 0;
  const glossary = loadGlossary();

  // -- glossary -------------------------------------------------------
  test('glossary: canonical is not flagged', () => {
    const hits = matchPhrases(tokens('Stickman memegang bintang'), glossary);
    expect(hits.every((h) => h.kind === 'canonical'), JSON.stringify(hits));
  });
  test('glossary: Stigmen -> Stickman', () => {
    const hits = matchPhrases(tokens('Stigmen kedua'), glossary);
    expect(hits.some((h) => h.kind === 'alias' && h.canonical === 'Stickman'), JSON.stringify(hits));
  });
  test('glossary: corrupted audit terms are hazards', () => {
    for (const phrase of ['dietro batu', 'lubang rawan', 'ujian ketarasan', 'tas kilawan', 'bintang lega']) {
      const hits = matchPhrases(tokens(phrase), glossary);
      expect(hits.some((h) => h.kind === 'hazard'), `${phrase} tidak terdeteksi: ${JSON.stringify(hits)}`);
    }
  });

  // -- script proofreading --------------------------------------------
  test('script: alias + hazard are reported', () => {
    const issues = auditText(wordsOf('Anak Stigman melihat bintang lega lalu masuk lubang rawan'), glossary);
    expect(issues.some((i) => i.code === 'glossary.alias'), 'alias tidak dilaporkan');
    expect(issues.filter((i) => i.code === 'glossary.hazard').length >= 2, JSON.stringify(issues));
  });
  test('script: clean sentence has no errors', () => {
    const issues = auditText(wordsOf('Stickman melihat bintang di langit malam.'), glossary);
    expect(!issues.some((i) => i.severity === 'error'), JSON.stringify(issues));
  });
  test('script: repeated word is an error', () => {
    const issues = auditText(wordsOf('dia dia dia pergi.'), glossary);
    expect(issues.some((i) => i.code === 'text.repeat'), JSON.stringify(issues));
  });
  test('script: ASR drift against the final script', () => {
    const issues = compareScript('Stickman melihat bintang lepas', wordsOf('Stigmen melihat bintang lega'));
    expect(issues.some((i) => i.code === 'script.drift' && i.suggestion === 'lepas'), JSON.stringify(issues));
  });

  // -- captions -------------------------------------------------------
  const capWords = [{ text: 'satu' }, { text: 'dua' }, { text: 'tiga' }];
  test('captions: overlap + out-of-audio are errors', () => {
    const caps = [
      { text: 'satu dua', start: 0, end: 1.2, words: [0, 1] },
      { text: 'tiga', start: 1.0, end: 5, words: [2] },
    ];
    const issues = auditCaptions(caps, capWords, 3, glossary);
    expect(issues.some((i) => i.code === 'caption.overlap'), JSON.stringify(issues));
    expect(issues.some((i) => i.code === 'caption.outOfAudio'), JSON.stringify(issues));
  });
  test('captions: sync clamps to audio and removes overlap', () => {
    const synced = syncCaptions([
      { text: 'satu dua', start: 0, end: 1.2, words: [0, 1] },
      { text: 'tiga', start: 1.0, end: 5, words: [2] },
    ], capWords, 3);
    expect(synced[1].start >= synced[0].end, JSON.stringify(synced));
    expect(synced[1].end <= 3, JSON.stringify(synced));
  });
  test('captions: text drift against the word range', () => {
    const issues = auditCaptions([{ text: 'salah', start: 0, end: 1, words: [0, 1] }], capWords, 3, glossary);
    expect(issues.some((i) => i.code === 'caption.textDrift'), JSON.stringify(issues));
  });
  test('captions: speaker color mismatch is reported', () => {
    const issues = auditCaptions(
      [{ text: 'satu', start: 0, end: 1, words: [0], speaker: 'anak', color: '#ffffff' }],
      capWords, 3, glossary, { anak: { name: 'Bima', captionColor: '#ffb347' } });
    expect(issues.some((i) => i.code === 'caption.color.mismatch'), JSON.stringify(issues));
  });
  test('captions: sync fills the speaker from words', () => {
    const synced = syncCaptions([{ text: 'halo', start: 0, end: 1, words: [0] }], [{ text: 'halo', speaker: 'anak' }], 2);
    expect(synced[0].speaker === 'anak', JSON.stringify(synced));
  });
  test('captions: a speaker change splits the chunk', () => {
    const caps = makeCaptions([
      { i: 0, text: 'halo', start: 0, end: 0.4, speaker: 'anak' },
      { i: 1, text: 'dunia', start: 0.4, end: 0.8, speaker: 'teman' },
    ], 2);
    expect(caps.length === 2 && caps[0].speaker === 'anak' && caps[1].speaker === 'teman', JSON.stringify(caps));
  });

  // -- storyboard -----------------------------------------------------
  const storyboard: any = {
    title: 'qa', fps: 30, aspect: '9:16', resolution: '1080p',
    defaultTransition: { type: 'whip', dur: 0.35, dir: 'left' },
    captionStyle: { y: 0.70, colors: { anak: '#ffb347' } },
    scenes: [
      {
        id: 's01', startWord: 0, location: 'hill',
        beats: [{ atWord: 0, action: 'anak mengangkat tangan ke bintang' }, { atWord: 5, action: 'bintang memerah' }],
        camera: { shots: [{ atWord: 0, type: 'orbit', dur: 1.2 }] },
      },
      {
        id: 's02', startWord: 20, location: 'cave', transition: { type: 'zoom', dur: 0.4, ease: 'inOutCubic' },
        beats: [{ atWord: 20, action: 'sesepuh muncul dari kabut' }, { atWord: 26, action: 'anak menerima tas' }],
      },
    ],
    continuity: {
      characters: { anak: { name: 'Bima', captionColor: '#ffb347', palette: { shirt: '#ef8f3c', hair: '#2b1a10' }, locked: true } },
      wardrobe: [{ character: 'anak', at: 82.5, from: '#ef8f3c', to: '#2f6fd0', trigger: 'bangun dari mimpi', prop: 'selimut' }],
      props: [
        { id: 'selimut', silhouette: 'selimut tebal', anchor: 'tepi kasur', detail: 'pola bintang jahitan' },
        { id: 'tas', silhouette: 'tas satchel', anchor: 'dua tangan', detail: 'tali kulit + gesper bintang' },
      ],
    },
    styleGuide: {
      visualLock: 'art-direction/visual-lock.json',
      palette: ['#0e1638', '#22305c', '#ffd23f'],
      saturationCap: 1.05,
      valueHierarchy: { background: 0.25, midground: 0.5, character: 0.85 },
      rimLight: '#9fc4ff',
      contactShadow: true,
      texture: 'paper grain + toon shading',
      characterLanguage: { stickman: 'anggota tipis tinta', portrait: 'kepala besar ekspresif', transition: 'kepala tumbuh dulu' },
    },
  };
  test('storyboard: complete document passes', () => {
    const issues = auditStoryboard(storyboard);
    const errors = issues.filter((i) => i.severity === 'error');
    expect(errors.length === 0, JSON.stringify(errors));
  });
  test('storyboard: wardrobe without trigger/prop fails', () => {
    const bad = JSON.parse(JSON.stringify(storyboard));
    delete bad.continuity.wardrobe[0].trigger;
    delete bad.continuity.wardrobe[0].prop;
    const issues = auditStoryboard(bad);
    expect(issues.some((i) => i.code === 'continuity.wardrobe.trigger'), JSON.stringify(issues));
  });
  test('storyboard: primitive prop fails', () => {
    const bad = JSON.parse(JSON.stringify(storyboard));
    bad.continuity.props[0] = { id: 'tas' };
    const issues = auditStoryboard(bad);
    expect(issues.some((i) => i.code === 'continuity.prop.field'), JSON.stringify(issues));
  });
  test('storyboard: a character named "stickman" fails', () => {
    const bad = JSON.parse(JSON.stringify(storyboard));
    bad.continuity.characters.anak.name = 'Stickman';
    const issues = auditStoryboard(bad);
    expect(issues.some((i) => i.code === 'continuity.character.name'), JSON.stringify(issues));
  });
  test('storyboard: duplicate subtitle color fails', () => {
    const bad = JSON.parse(JSON.stringify(storyboard));
    bad.continuity.characters.teman = {
      name: 'Sari', captionColor: '#ffb347', palette: { shirt: '#2fa39a', hair: '#1c2430' }, locked: true,
    };
    bad.captionStyle.colors.teman = '#ffb347';
    const issues = auditStoryboard(bad);
    expect(issues.some((i) => i.code === 'continuity.character.captionColor'), JSON.stringify(issues));
  });
  test('storyboard: oversaturated style guide warns', () => {
    const bad = JSON.parse(JSON.stringify(storyboard));
    bad.styleGuide.saturationCap = 1.8;
    const issues = auditStoryboard(bad);
    expect(issues.some((i) => i.code === 'style.saturation'), JSON.stringify(issues));
  });
  test('storyboard: missing visual lock warns', () => {
    const bad = JSON.parse(JSON.stringify(storyboard));
    delete bad.styleGuide.visualLock;
    const issues = auditStoryboard(bad);
    expect(issues.some((i) => i.code === 'style.visualLock'), JSON.stringify(issues));
  });

  // -- engine (browser): camera fit/audit + spatial audit --------------
  if (opts.engine !== false) {
    const { server, port } = await startServer(SKILL_ROOT);
    try {
      const browser = await launchBrowser();
      try {
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${port}/skill/src/viewer.html`);
        const engine = await page.evaluate(async () => {
          const url = '/skill/specs/qa_engine.js';
          const mod = await import(url);
          return mod.runEngineQa();
        });
        results.push(...engine.results);
      } finally {
        await browser.close();
      }
    } catch (e) {
      results.push({ name: 'engine (browser)', ok: false, error: String(e) });
    } finally {
      server.close();
    }
  }

  const failed = results.filter((r) => !r.ok);
  return { ok: failed.length === 0, passed: results.length - failed.length, total: results.length, failures: failed, results };
}

export async function main(argv: string[] = []): Promise<number> {
  const report = await runQa({ engine: !argv.includes('--no-engine') });
  console.log(JSON.stringify(report, null, 2));
  return report.ok ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error(e?.stack ?? String(e)); process.exit(1); });
}
