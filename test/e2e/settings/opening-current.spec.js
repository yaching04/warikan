// E2E: 設定の「残りの支払い」に、精算・支払い・受け取りを反映した今の残りが出る（ホーム・台帳と同じ値）。編集ダイアログでも今の残りを直せる
const { sleep, tap, launch, openPage, seedState, reporter, APPURL: URL } = require('../helpers');
const R = reporter();
const ck = R.ck;

const readCards = (p) => p.evaluate(() => {
  const card = document.querySelector('[data-card=opening]');
  const s = WarikanStore.load();
  const total = WarikanLogic.ledgerTotal(s.ledger);
  return {
    now: card && card.querySelector('[data-opening-now]') && card.querySelector('[data-opening-now]').textContent.trim(),
    btn: card && card.querySelector('[data-act=edit-opening]') && card.querySelector('[data-act=edit-opening]').textContent.trim(),
    note: card && card.innerText,
    total,
    opening: (s.ledger || []).find((e) => e.kind === 'opening') || null,
    home: document.querySelector('[data-card=tsuke]') ? document.querySelector('[data-card=tsuke]').innerText.replace(/\s+/g, ' ') : null,
  };
});

async function settings(p) {
  await tap(p, '[data-tab=set]');
  await sleep(200);
  return readCards(p);
}
async function home(p) {
  await tap(p, '[data-tab=home]');
  await sleep(200);
  return readCards(p);
}

(async () => {
  const b = await launch();
  const { page: p, errs } = await openPage(b);
  await p.goto(URL, { waitUntil: 'networkidle0' });
  await seedState(p);
  await p.reload({ waitUntil: 'networkidle0' });
  await sleep(200);

  let s = await settings(p);
  ck('何もなければ「まだありません」と「設定する」', s.now === 'まだありません' && s.btn === '設定する', JSON.stringify(s));

  // これまでの残り 250,000（自分 → 相手）
  await tap(p, '[data-act=edit-opening]');
  await sleep(200);
  await tap(p, '[data-open-from=yamada]');
  await p.evaluate(() => { const a = document.getElementById('openAmt'); a.value = '250000'; a.dispatchEvent(new Event('input', { bubbles: true })); });
  await tap(p, '#openForm button[type=submit]');
  await sleep(300);
  s = await settings(p);
  ck('これまでの残りを入れると 自分 → 相手 ¥250,000', /たろう → はなこ/.test(s.now) && /¥250,000/.test(s.now) && s.btn === '編集する', JSON.stringify(s));

  // 11月の精算を残りに足す（carry +38,000）
  await p.evaluate(() => {
    const st = WarikanStore.load();
    WarikanStore.addCarry(st, '2026-11', 38000, { paid: 0, carried: 38000 });
  });
  await p.reload({ waitUntil: 'networkidle0' });
  await sleep(200);
  const h1 = await home(p);
  s = await settings(p);
  ck('精算で増えた分を反映して ¥288,000（ホームと同じ）', /¥288,000/.test(s.now) && /¥288,000/.test(h1.home || '') && s.total === 288000, JSON.stringify({ s, h1 }));

  // 「支払った」30,000
  await tap(p, '[data-tab=home]');
  await sleep(200);
  await tap(p, '[data-card=tsuke] [data-act=repay]');
  await sleep(200);
  await p.evaluate(() => { const a = document.getElementById('repayAmt'); a.value = '30000'; a.dispatchEvent(new Event('input', { bubbles: true })); });
  await tap(p, '#repayForm button[type=submit]');
  await sleep(300);
  s = await settings(p);
  ck('「支払った」で減って ¥258,000', /たろう → はなこ/.test(s.now) && /¥258,000/.test(s.now) && s.total === 258000, JSON.stringify(s));

  // 向きが逆になる（相手 → 自分）
  await p.evaluate(() => {
    const st = WarikanStore.load();
    WarikanStore.addCarry(st, '2026-12', -300000, { paid: 0, carried: 300000 });
  });
  await p.reload({ waitUntil: 'networkidle0' });
  await sleep(200);
  const h2 = await home(p);
  s = await settings(p);
  ck('向きが逆になったら 相手 → 自分 ¥42,000（ホームと同じ）', /はなこ → たろう/.test(s.now) && /¥42,000/.test(s.now) && /はなこ → たろう/.test(h2.home || '') && /¥42,000/.test(h2.home || ''), JSON.stringify({ s, h2 }));

  // 全部払って残り0。これまでの残りは残っているので編集できる
  await p.evaluate(() => {
    const st = WarikanStore.load();
    const total = WarikanLogic.ledgerTotal(st.ledger);
    WarikanStore.addRepayment(st, WarikanLogic.repaymentSigned(total, Math.abs(total)), '2026-12');
  });
  await p.reload({ waitUntil: 'networkidle0' });
  await sleep(200);
  s = await settings(p);
  ck('残りが0なら「まだありません」', s.now === 'まだありません' && s.total === 0, JSON.stringify(s));
  ck('残りが0でも、これまでの残りがあれば編集できる', !!s.opening && s.btn === '編集する', JSON.stringify(s));
  await tap(p, '[data-act=edit-opening]');
  await sleep(200);
  ck('編集ボタンで残りの支払いのダイアログが開く', await p.evaluate(() => !!(document.getElementById('dlg').open && document.getElementById('openForm'))));
  await tap(p, '#openForm [data-act=close]');
  await sleep(200);
  ck('ページエラーなし', errs.length === 0, errs.join(' | '));

  // ---- 編集ダイアログ: 今の残りを直す ----
  const dlgState = (pg) => pg.evaluate(() => ({
    open: document.getElementById('dlg').open,
    amt: document.getElementById('openAmt') && document.getElementById('openAmt').value,
    from: (document.querySelector('#openForm .pick.on') || {}).dataset ? document.querySelector('#openForm .pick.on').dataset.openFrom : null,
    note: document.getElementById('openForm') && document.getElementById('openForm').innerText,
    del: !!document.querySelector('#openForm [data-act=del-opening]'),
  }));
  const ledgerNow = (pg) => pg.evaluate(() => {
    const s = WarikanStore.load();
    return { total: WarikanLogic.ledgerTotal(s.ledger), entries: (s.ledger || []).map((e) => [e.kind, e.signed]) };
  });
  const saveDlg = async (pg, from, amt) => {
    await tap(pg, '[data-open-from=' + from + ']');
    await sleep(150);
    await pg.evaluate((v) => { const a = document.getElementById('openAmt'); a.value = v; a.dispatchEvent(new Event('input', { bubbles: true })); }, amt);
    await tap(pg, '#openForm button[type=submit]');
    await sleep(300);
  };
  const ledgerRows = async (pg) => {
    await tap(pg, '[data-tab=home]');
    await sleep(200);
    await tap(pg, '[data-card=tsuke] .tsuke-body');
    await sleep(250);
    const rows = await pg.evaluate(() => [...document.querySelectorAll('.lrow')].map((r) => ({ text: r.innerText.replace(/\s+/g, ' '), del: !!r.querySelector('[data-act=del-ledger]') })));
    await tap(pg, '[data-act=close-ledger]');
    await sleep(200);
    return rows;
  };

  const { page: e, errs: eerrs } = await openPage(b);
  await e.goto(URL, { waitUntil: 'networkidle0' });
  await seedState(e);
  // これまでの残り 250,000 → 11月分 +38,000 → 支払った 30,000 ＝ 今の残り 258,000
  await e.evaluate(() => {
    const st = WarikanStore.load();
    WarikanStore.setOpening(st, 'yamada', 250000);
    WarikanStore.addCarry(st, '2026-11', 38000, { paid: 0, carried: 38000 });
    WarikanStore.addRepayment(st, -30000, '2026-11');
  });
  await e.reload({ waitUntil: 'networkidle0' });
  await sleep(200);
  await settings(e);
  await tap(e, '[data-act=edit-opening]');
  await sleep(250);
  let d = await dlgState(e);
  ck('精算・支払い後に編集ダイアログを開くと、今の残り 258000 と向きが入っている', d.open && d.amt === '258000' && d.from === 'yamada', JSON.stringify(d));
  ck('ダイアログの説明は今の残りを直せる内容', /今の残り/.test(d.note || '') && !/使い始める前/.test(d.note || ''), JSON.stringify(d.note));
  const before = await ledgerNow(e);
  await saveDlg(e, 'yamada', '100000');
  let s1 = await settings(e);
  let l1 = await ledgerNow(e);
  let h = await home(e);
  ck('金額を 100,000 に直して保存すると、設定もホームも ¥100,000', /¥100,000/.test(s1.now) && /たろう → はなこ/.test(s1.now) && /¥100,000/.test(h.home || '') && l1.total === 100000, JSON.stringify({ s1, h: h.home, l1 }));
  ck('過去の記録はそのまま残り、「残りの調整」が差額 −158,000 で1件足される',
    JSON.stringify(l1.entries.slice(0, 3)) === JSON.stringify(before.entries) && l1.entries.length === 4 && JSON.stringify(l1.entries[3]) === JSON.stringify(['adjust', -158000]), JSON.stringify({ before, l1 }));
  let rows = await ledgerRows(e);
  ck('支払いの記録に「残りの調整」が出て、消せる', rows.some((r) => /残りの調整/.test(r.text) && /−¥158,000/.test(r.text) && r.del), JSON.stringify(rows));

  // 向きを逆にして保存
  await settings(e);
  await tap(e, '[data-act=edit-opening]');
  await sleep(250);
  d = await dlgState(e);
  ck('もう一度開くと直したあとの 100000', d.amt === '100000' && d.from === 'yamada', JSON.stringify(d));
  await saveDlg(e, 'kanojo', '5000');
  s1 = await settings(e);
  h = await home(e);
  l1 = await ledgerNow(e);
  ck('向きを逆にして 5,000 にすると、はなこ → たろう ¥5,000（ホームと同じ）', /はなこ → たろう/.test(s1.now) && /¥5,000/.test(s1.now) && /はなこ → たろう/.test(h.home || '') && /¥5,000/.test(h.home || '') && l1.total === -5000, JSON.stringify({ s1, h: h.home, l1 }));

  // 「消す」で今の残りを 0 に
  await settings(e);
  await tap(e, '[data-act=edit-opening]');
  await sleep(250);
  d = await dlgState(e);
  ck('逆向きのときも入力欄は 5000、向きは ふたりめ', d.amt === '5000' && d.from === 'kanojo' && d.del, JSON.stringify(d));
  await tap(e, '#openForm [data-act=del-opening]');
  await sleep(300);
  s1 = await settings(e);
  h = await home(e);
  l1 = await ledgerNow(e);
  ck('「消す」で今の残りが0になり「まだありません」（ホームも残りなし）', s1.now === 'まだありません' && l1.total === 0 && /残りなし/.test(h.home || ''), JSON.stringify({ s1, h: h.home, l1 }));
  ck('0 にしたあとも履歴（これまでの残り・11月分・支払った・調整）は残っている', ['opening', 'carry', 'repayment', 'adjust'].every((k) => l1.entries.some((x) => x[0] === k)) && JSON.stringify(l1.entries.slice(0, 3)) === JSON.stringify(before.entries), JSON.stringify(l1));
  ck('残りが0でも記録があれば「編集する」', s1.btn === '編集する', JSON.stringify(s1));

  // 0 の状態から、空欄で保存ではなく金額を入れて保存 → 0 にする（空欄保存）
  await settings(e);
  await tap(e, '[data-act=edit-opening]');
  await sleep(250);
  d = await dlgState(e);
  ck('残り0のときは入力欄が空', d.open && d.amt === '' && !d.del, JSON.stringify(d));
  await saveDlg(e, 'kanojo', '3000');
  l1 = await ledgerNow(e);
  ck('残り0から 3,000（逆向き）を入れると −3,000', l1.total === -3000, JSON.stringify(l1));
  await settings(e);
  await tap(e, '[data-act=edit-opening]');
  await sleep(250);
  await e.evaluate(() => { const a = document.getElementById('openAmt'); a.value = ''; a.dispatchEvent(new Event('input', { bubbles: true })); });
  await tap(e, '#openForm button[type=submit]');
  await sleep(300);
  l1 = await ledgerNow(e);
  ck('空欄で保存すると今の残りが0になる', l1.total === 0, JSON.stringify(l1));

  // 調整を支払いの記録から消すと、調整前の残りに戻る
  await e.evaluate(() => { const st = WarikanStore.load(); WarikanStore.setCurrentRemaining(st, 'yamada', 20000); });
  await e.reload({ waitUntil: 'networkidle0' });
  await sleep(200);
  rows = await ledgerRows(e);
  const adjRow = rows.findIndex((r) => /残りの調整/.test(r.text) && /¥20,000/.test(r.text));
  await tap(e, '[data-tab=home]');
  await sleep(150);
  await tap(e, '[data-card=tsuke] .tsuke-body');
  await sleep(250);
  await e.evaluate(() => { const r = [...document.querySelectorAll('.lrow')].find((x) => /残りの調整/.test(x.innerText) && /20,000/.test(x.innerText)); r.querySelector('[data-act=del-ledger]').click(); });
  await sleep(200);
  await tap(e, '[data-act=del-ledger-ok]');
  await sleep(300);
  l1 = await ledgerNow(e);
  ck('支払いの記録から調整を消すと、調整前の残り0に戻る', adjRow >= 0 && l1.total === 0, JSON.stringify({ adjRow, l1 }));
  await tap(e, '[data-act=close-ledger]');
  await sleep(200);

  // 履歴がこれまでの残りだけなら、これまでどおり持ち越しを直接書き換える
  await e.evaluate(() => {
    localStorage.removeItem(WarikanStore.KEY);
    const st = WarikanStore.load();
    WarikanStore.setOpening(st, 'yamada', 250000);
  });
  await e.reload({ waitUntil: 'networkidle0' });
  await sleep(200);
  await settings(e);
  await tap(e, '[data-act=edit-opening]');
  await sleep(250);
  d = await dlgState(e);
  ck('これまでの残りだけなら、入力欄はその金額 250000', d.amt === '250000', JSON.stringify(d));
  await saveDlg(e, 'yamada', '200000');
  l1 = await ledgerNow(e);
  ck('履歴がなければ調整を足さず、これまでの残りを直接書き換える', JSON.stringify(l1.entries) === JSON.stringify([['opening', 200000]]), JSON.stringify(l1));

  // 初回のホームの「入力する」
  await e.evaluate(() => { localStorage.removeItem(WarikanStore.KEY); });
  await e.reload({ waitUntil: 'networkidle0' });
  await sleep(200);
  await tap(e, '[data-tab=home]');
  await sleep(200);
  const hint = await e.evaluate(() => !!document.querySelector('[data-card=tsuke] [data-act=edit-opening]'));
  await tap(e, '[data-card=tsuke] [data-act=edit-opening]');
  await sleep(250);
  d = await dlgState(e);
  ck('初回のホームの「入力する」でダイアログが開き、入力欄は空', hint && d.open && d.amt === '', JSON.stringify({ hint, d }));
  await saveDlg(e, 'kanojo', '4000');
  l1 = await ledgerNow(e);
  h = await home(e);
  ck('初回の入力はこれまでどおり「これまでの残り」として入り、ホームに出る', JSON.stringify(l1.entries) === JSON.stringify([['opening', -4000]]) && /¥4,000/.test(h.home || ''), JSON.stringify({ l1, h: h.home }));
  ck('ページエラーなし（編集）', eerrs.length === 0, eerrs.join(' | '));


  // 共有モード（メモリバックエンド）: 相手の操作が入っても、設定画面を開けば最新
  const { page: q, errs: qerrs } = await openPage(b, { memorySync: true });
  await q.goto(URL, { waitUntil: 'networkidle0' });
  await seedState(q);
  await q.evaluate(() => {
    const st = WarikanStore.load();
    WarikanStore.setOpening(st, 'yamada', 100000);
  });
  await q.reload({ waitUntil: 'networkidle0' });
  await sleep(300);
  const shared = await q.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    await WarikanSync.startShare();
    const inv = WarikanSync.status();
    window.__partnerBox = { state: WarikanStore.normalize(WarikanStore.defaultState()) };
    const partner = WarikanSync.createClient({
      backend: new WarikanSync.MemoryBackend(window.__warikanSyncMemoryDb),
      ephemeral: true,
      hooks: {
        getState: () => window.__partnerBox.state,
        replaceState: (n) => { window.__partnerBox.state = WarikanStore.normalize(n); },
        onStatus: () => {},
      },
    });
    await partner.join(inv.hid, inv.token);
    await wait(800);
    return { active: WarikanSync.isActive(), partnerActive: partner.isActive(), partnerMe: partner.me() };
  });
  ck('共有を始めて相手が参加できる', shared.active && shared.partnerActive, JSON.stringify(shared));
  let qs = await settings(q);
  ck('共有中の設定: 自分 → 相手 ¥100,000', /¥100,000/.test(qs.now), JSON.stringify(qs));
  await tap(q, '[data-tab=set]');
  // 相手が 40,000 を支払う
  const partnerPaid = await q.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const before = JSON.stringify(WarikanStore.load().ledger);
    const st = WarikanStore.normalize(JSON.parse(JSON.stringify(window.__partnerBox.state)));
    WarikanStore.addRepayment(st, -40000, '2026-11');
    window.__partnerBox.state = st;
    for (let i = 0; i < 30 && JSON.stringify(WarikanStore.load().ledger) === before; i++) await wait(200);
    return { ledger: WarikanStore.load().ledger.map((e) => [e.kind, e.signed]) };
  });
  await sleep(500);
  const onSet = await readCards(q);
  ck('相手が支払った分が同期される', onSet.total === 60000, JSON.stringify({ partnerPaid, onSet }));
  await tap(q, '[data-tab=home]');
  await sleep(200);
  qs = await settings(q);
  ck('共有中でも設定画面を開くと今の残り ¥60,000', /¥60,000/.test(qs.now) && !/¥100,000/.test(qs.now), JSON.stringify(qs));
  ck('ページエラーなし（共有）', qerrs.length === 0, qerrs.join(' | '));

  await b.close();
  R.done();
})().catch((e) => { console.error(e); process.exit(1); });
