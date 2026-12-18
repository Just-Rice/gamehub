// Regression checks for the Dec 2026 bug audit. Serve the repo (python3 -m http.server 8000),
// then: node tests/bug-audit.js [baseUrl] [phone|desktop] [testA,testB]
// Each line prints BUG or ok. Some checks patch a game file in flight (page.route) to reach
// the buggy state quickly; the patches only shorten setup, they don't change the logic under test.
const { chromium } = require('playwright');
const BASE = process.argv[2] || 'http://localhost:8000/';
const SIZE = process.argv[3] || 'desktop';
const HOOK = `\n;(function(){var r=GameHub.register;GameHub.register=function(d){var m=d.mount;d.mount=function(api){window.__api=api;return m(api)};return r(d)}})();\n`;

async function newPage(browser, tweaks = {}) {
  const ctxOpts = SIZE === 'phone'
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
    : { viewport: { width: 1280, height: 800 } };
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') page.errors.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  await page.route('**/js/**/*.js', async route => {
    const url = route.request().url();
    const resp = await route.fetch();
    let body = await resp.text();
    if (url.endsWith('/engine.js')) body += HOOK;
    for (const [file, pairs] of Object.entries(tweaks)) {
      if (url.endsWith(file)) for (const [a, b] of pairs) {
        if (!body.includes(a)) throw new Error('tweak not found: ' + a);
        body = body.replace(a, b);
      }
    }
    route.fulfill({ response: resp, body });
  });
  return page;
}
const hud = (page, label) => page.evaluate(l => {
  const items = [...document.querySelectorAll('.hud-item')];
  const it = items.find(i => i.querySelector('.hud-label').textContent === l);
  return it && it.querySelector('.hud-value').textContent;
}, label);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
function report(name, bug, detail) { results.push({ name, bug, detail }); console.log((bug ? 'BUG  ' : 'ok   ') + name + ' — ' + detail); }

const tests = {
  async breakoutLevelSkip(b) {
    // One brick only, so clearing a level is quick: the test ball is aimed straight up.
    const p = await newPage(b, { 'breakout.js': [['if (!bricks.length) nextLevel();', 'if (level === 1 && api.keys.k) bricks.length = 0; if (!bricks.length) nextLevel();']] });
    await p.goto(BASE + '#breakout'); await sleep(400);
    // Move paddle under the single brick (x 22..74).
    await p.evaluate(() => { const c = document.querySelector('canvas'); const r = c.getBoundingClientRect();
      c.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + 48 / 600 * r.width, clientY: r.top + r.height / 2, bubbles: true })); });
    await p.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' })));
    await sleep(300);
    // Test hook: holding "k" removes the remaining level-1 bricks (stands in for breaking the last brick).
    await p.evaluate(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k' })); window.dispatchEvent(new KeyboardEvent('keyup', { key: 'k' })); });
    await p.evaluate(() => { window.__api.keys.k = true; requestAnimationFrame(() => requestAnimationFrame(() => { delete window.__api.keys.k; })); });
    await p.waitForSelector('.overlay', { timeout: 8000 }).catch(() => {});
    await sleep(1000);
    const lvl = await hud(p, 'Level');
    const title = await p.$eval('.overlay h2', e => e.textContent).catch(() => null);
    report('Breakout: clearing a level', +lvl > 2, `HUD Level ${lvl} one second after clearing level 1; overlay "${title}"`);
  },
  async invadersCrash(b) {
    // More bombs, no shields, so the ship is hit while 2+ bombs are falling.
    const p = await newPage(b, { 'invaders.js': [['var chance = (0.5 + wave * 0.18) * dt;', 'var chance = 40 * dt;'], ['bombs.length < 4 + wave', 'bombs.length < 30'], ['for (var s = 0; s < 4; s++) {', 'for (var s = 0; s < 0; s++) {']] });
    await p.goto(BASE + '#invaders'); await sleep(6000);
    const lives = await hud(p, 'Lives');
    const ov = await p.$('.overlay .gbtn.primary'); if (ov) { await ov.click(); await sleep(300); }
    const t1 = await p.evaluate(() => document.querySelector('canvas').toDataURL());
    await sleep(500);
    const t2 = await p.evaluate(() => document.querySelector('canvas').toDataURL());
    report('Space Invaders: ship hit with several bombs in flight', p.errors.length > 0 || t1 === t2,
      `lives ${lives}, game over card: ${!!ov}, after Play again canvas frozen: ${t1 === t2}, errors: ${JSON.stringify(p.errors.slice(0, 2))}`);
  },
  async whackLinger(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#whack');
    let idx = -1;
    for (let i = 0; i < 40 && idx < 0; i++) { await sleep(100); idx = await p.evaluate(() => [...document.querySelectorAll('.cell')].findIndex(c => c.textContent === '🐹')); }
    await p.keyboard.press(String(idx + 1));
    await sleep(400);
    const txt = await p.evaluate(i => document.querySelectorAll('.cell')[i].textContent, idx);
    report('Whack-a-Mole: hit mole marker', txt === '💫', `cell ${idx + 1} shows "${txt}" 400ms after the hit (should clear after 110ms)`);
    // best streak line
  },
  async resetScores(b) {
    const p = await newPage(b);
    await p.goto(BASE);
    await p.evaluate(() => { const s = (k, v) => localStorage.setItem('gh:' + k, JSON.stringify(v));
      s('best:snake', 5); s('mines:best:easy', 42); s('memory:best:4×4', 12); s('ttt:record', { w: 2, l: 1, d: 3 });
      s('c4:record', { w: 1, l: 0, d: 0 }); s('wordle:stats', { played: 3, won: 2, streak: 1, best: 2 }); s('sound', false); s('mines:level', 'hard'); });
    await p.click('#resetBtn'); await sleep(200);
    const left = await p.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('gh:')));
    const scoreKeys = left.filter(k => !/^gh:(sound|mines:level|memory:size|ttt:mode|c4:mode)$/.test(k));
    report('Hub: Reset scores', scoreKeys.length > 0, `score keys left after reset: ${JSON.stringify(scoreKeys)}; settings kept: ${JSON.stringify(left.filter(k => !scoreKeys.includes(k)))}`);
  },
  async ttt2pDraw(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#tictactoe');
    await p.evaluate(() => localStorage.setItem('gh:ttt:mode', '"2p"')); await p.reload(); await sleep(300);
    // X:1,3,4,8,9? Use a known draw: X5 O1 X9 O3 X2 O8 X7 O4 X6 -> cells 1-indexed
    for (const k of ['5', '1', '9', '3', '2', '8', '7', '4', '6']) { await p.keyboard.press(k); await sleep(30); }
    await sleep(700);
    const rec = await p.evaluate(() => localStorage.getItem('gh:ttt:record'));
    const title = await p.$eval('.overlay h2', e => e.textContent).catch(() => null);
    report('Tic Tac Toe: 2-player draw', rec && JSON.parse(rec).d > 0, `overlay "${title}", vs-CPU record now ${rec}`);
  },
  async c42pDraw(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#connect4');
    await p.evaluate(() => localStorage.setItem('gh:c4:mode', '"2p"')); await p.reload(); await sleep(300);
    // DRAW_SEQ (bottom of file) fills the board with no four-in-a-row.
    for (const c of DRAW_SEQ) { await p.keyboard.press(String(c + 1)); await p.waitForFunction(() => !/thinking/.test(document.querySelector('.msg').textContent), null, {timeout: 3000}).catch(()=>{}); await sleep(700); }
    await sleep(1200);
    const rec = await p.evaluate(() => localStorage.getItem('gh:c4:record'));
    const title = await p.$eval('.overlay h2', e => e.textContent).catch(() => null);
    report('Connect Four: 2-player draw', rec && JSON.parse(rec).d > 0, `overlay "${title}", vs-CPU record now ${rec}`);
  },
  async tetrisRepeat(b) {
    const p = await newPage(b, { 'tetris.js': [['var d = 0;\n      while', 'window.__hd = (window.__hd || 0) + 1; var d = 0;\n      while']] });
    await p.goto(BASE + '#tetris'); await sleep(300);
    await p.evaluate(() => { for (let i = 0; i < 4; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', repeat: i > 0 })); });
    await sleep(100);
    const n = await p.evaluate(() => window.__hd);
    report('Tetris: holding Space (key auto-repeat)', n > 1, `pieces hard-dropped by one held Space press (1 press + 3 auto-repeat keydowns): ${n}`);
  },
  async stuckKeys(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#pong'); await sleep(300);
    await p.evaluate(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp' })); window.dispatchEvent(new Event('blur')); });
    const stuck = await p.evaluate(() => !!window.__api.keys.ArrowUp);
    report('Engine: key held while the window loses focus', stuck, `ArrowUp still "held" after window blur with no keyup: ${stuck} (paddle keeps moving)`);
  },
  async simonFirstFail(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#simon');
    // Record which pad lights during playback.
    await p.evaluate(() => { window.__lit = []; document.querySelectorAll('.cell').forEach((el, i) => new MutationObserver(() => { if (el.style.opacity === '1') window.__lit.push(i); }).observe(el, { attributes: true })); });
    await p.waitForFunction(() => /Your turn/.test(document.querySelector('.msg').textContent), null, { timeout: 5000 });
    const lit = await p.evaluate(() => window.__lit[0]);
    await p.keyboard.press(String(((lit + 1) % 4) + 1));
    await sleep(300);
    const lines = await p.$$eval('.overlay p', ps => ps.map(x => x.textContent)).catch(() => []);
    report('Simon: wrong pad on round 1', lines.join(' ').includes('Rounds: 1'), `game-over card says ${JSON.stringify(lines)} with zero rounds completed`);
  },
  async simonReplay(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#simon');
    await p.evaluate(() => { window.__lit = []; document.querySelectorAll('.cell').forEach((el, i) => new MutationObserver(() => { if (el.style.opacity === '1') window.__lit.push(i); }).observe(el, { attributes: true })); });
    const waitTurn = () => p.waitForFunction(() => /Your turn/.test(document.querySelector('.msg').textContent), null, { timeout: 8000 });
    let changed = 0, tries = 0;
    for (let t = 0; t < 6; t++) {
      await waitTurn();
      let seq = await p.evaluate(() => window.__lit.splice(0));
      // round 1: answer right; then deliberately fail round 2 and see the replay.
      for (const s of seq) { await p.keyboard.press(String(s + 1)); await sleep(60); }
      await p.evaluate(() => window.__lit.length = 0);
      await waitTurn();
      const seq2 = await p.evaluate(() => window.__lit.splice(0));
      await p.keyboard.press(String(((seq2[0] + 1) % 4) + 1)); // wrong
      await p.evaluate(() => window.__lit.length = 0);
      await waitTurn();
      const seq3 = await p.evaluate(() => window.__lit.splice(0));
      tries++;
      if (JSON.stringify(seq2) !== JSON.stringify(seq3)) { changed++; report('Simon: replay after a wrong pad', true, `round showed ${JSON.stringify(seq2)}, replay showed ${JSON.stringify(seq3)}`); return; }
      await p.reload(); await p.evaluate(() => { window.__lit = []; document.querySelectorAll('.cell').forEach((el, i) => new MutationObserver(() => { if (el.style.opacity === '1') window.__lit.push(i); }).observe(el, { attributes: true })); });
    }
    report('Simon: replay after a wrong pad', false, `replay matched in ${tries} tries`);
  },
  async wordleFocusedKey(b) {
    if (SIZE === 'phone') return;
    const p = await newPage(b);
    await p.goto(BASE + '#wordle'); await sleep(300);
    for (const ch of 'ABOUT') await p.click(`.key:text-is("${ch}")`);
    await p.keyboard.press('Enter');
    await sleep(1500);
    const row2 = await p.evaluate(() => [...document.querySelectorAll('.tile, .wtile, .board .cell')].slice(5, 10).map(t => t.textContent).join(''));
    report('Wordle: physical Enter after clicking on-screen keys', row2.length > 0, `row 2 after submitting ABOUT: "${row2}" (focused "T" key was also clicked by Enter)`);
  },
  async hangmanCtrl(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#hangman'); await sleep(300);
    await p.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true })));
    const dis = await p.$eval('.key:text-is("R")', e => e.disabled);
    report('Hangman: Ctrl/Cmd shortcuts (e.g. Ctrl+R)', dis, `"R" was guessed by Ctrl+R: ${dis}`);
  },
  async memorySwitch(b) {
    const p = await newPage(b);
    await p.goto(BASE + '#memory');
    await p.click('.gbtn:text-is("6×6")'); await sleep(200);
    for (let t = 0; t < 10; t++) {
      const cells = await p.$$('.board .cell');
      await cells[30].dispatchEvent('pointerdown'); await cells[35].dispatchEvent('pointerdown');
      const busy = await p.evaluate(() => [...document.querySelectorAll('.board .cell')].filter(c => c.textContent && !c.classList.contains('filled')).length);
      if (busy === 2) { await p.click('.gbtn:text-is("4×4")'); await sleep(900); break; }
      await p.click('.gbtn:text-is("6×6")'); await sleep(100);
    }
    report('Memory Match: change size while a mismatch is showing', p.errors.length > 0, `errors: ${JSON.stringify(p.errors.slice(0, 2))}`);
  },
  async allGamesSmoke(b) {
    const p = await newPage(b);
    await p.goto(BASE); await sleep(300);
    const ids = await p.evaluate(() => GameHub.games.map(g => g.id));
    const vw = SIZE === 'phone' ? 390 : 1280;
    const bad = [];
    for (const id of ids) {
      await p.evaluate(i => GameHub.launch(i), id); await sleep(500);
      for (const k of ['ArrowLeft', 'ArrowUp', ' ', 'Enter', '1', 'a']) await p.keyboard.press(k);
      await sleep(200);
      const sw = await p.evaluate(() => document.documentElement.scrollWidth);
      if (sw > vw) bad.push(id + ' scrollWidth ' + sw);
    }
    await p.keyboard.press('Escape');
    report('All 15 games launch' , p.errors.length > 0, `errors: ${JSON.stringify(p.errors)}; sideways overflow: ${JSON.stringify(bad)}`);
  }
};

// Columns (0-based) for a 42-move Connect Four game that ends in a draw.
const DRAW_SEQ = [0,2,0,0,0,0,1,0,1,1,1,1,4,1,4,2,2,2,2,3,2,3,3,3,3,4,3,6,4,4,5,4,5,5,5,6,6,6,6,5,6,5];

(async () => {
  const browser = await chromium.launch();
  const only = process.argv[4] ? process.argv[4].split(',') : Object.keys(tests);
  for (const name of only) {
    try { await tests[name](browser); } catch (e) { console.log('ERR  ' + name + ': ' + e.message.split('\n')[0]); }
  }
  await browser.close();
})();
