// E2E: 設定の「残りの支払い」に、精算・支払い・受け取りを反映した今の残りが出る（ホーム・台帳と同じ値）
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
  ck('何もなければ「まだありません」と「これまでの残りを設定する」', s.now === 'まだありません' && s.btn === 'これまでの残りを設定する', JSON.stringify(s));

  // これまでの残り 250,000（自分 → 相手）
  await tap(p, '[data-act=edit-opening]');
  await sleep(200);
  await tap(p, '[data-open-from=yamada]');
  await p.evaluate(() => { const a = document.getElementById('openAmt'); a.value = '250000'; a.dispatchEvent(new Event('input', { bubbles: true })); });
  await tap(p, '#openForm button[type=submit]');
  await sleep(300);
  s = await settings(p);
  ck('これまでの残りを入れると 自分 → 相手 ¥250,000', /たろう → はなこ/.test(s.now) && /¥250,000/.test(s.now) && s.btn === 'これまでの残りを編集する', JSON.stringify(s));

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
  ck('残りが0でも、これまでの残りがあれば編集できる', !!s.opening && s.btn === 'これまでの残りを編集する', JSON.stringify(s));
  await tap(p, '[data-act=edit-opening]');
  await sleep(200);
  ck('編集ボタンでこれまでの残りのダイアログが開く', await p.evaluate(() => !!(document.getElementById('dlg').open && document.getElementById('openForm'))));
  await tap(p, '#openForm [data-act=close]');
  await sleep(200);
  ck('ページエラーなし', errs.length === 0, errs.join(' | '));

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
