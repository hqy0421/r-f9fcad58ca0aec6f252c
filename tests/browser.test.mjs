import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listenPress } from '../server/app.mjs';
import { launchChromium, until } from './chromium.mjs';
import { inFrame, openDesk, selectEdition, selectRecipe, signCurrent, startRun } from './desk-driver.mjs';

test('Chromium 实际排版、资源竞争、签样与复跑入口', async t => {
  const press = await listenPress();
  t.after(press.close);
  const browser = await launchChromium();
  t.after(browser.close);
  const { channel } = browser;
  t.diagnostic(browser.browser.product);

  await openDesk(channel, press.url);
  const token = await startRun(channel);
  const hero = await inFrame(channel, "doc.querySelector('#cover-art').naturalWidth", '真实图稿到达');
  assert.equal(hero, 960);
  const resource = await inFrame(channel, `(() => {
    const roles = ['hero', 'draft', 'style'];
    const rows = win.performance.getEntriesByType('resource')
      .filter(row => roles.some(role => new URL(row.name).pathname.endsWith('/' + role)));
    if (!roles.every(role => rows.some(row => new URL(row.name).pathname.endsWith('/' + role)))) return null;
    return rows.map(row => ({ name: row.name, end: row.responseEnd, transfer: row.transferSize, protocol: row.nextHopProtocol }));
  })()`, '三项浏览器资源记录');
  for (const role of ['hero', 'draft', 'style']) {
    const row = resource.find(item => new URL(item.name).pathname.endsWith('/' + role));
    assert.ok(row.transfer > 0 && row.end > 0, role);
    assert.equal(row.protocol, 'http/1.1');
  }
  // 冷轮素材由本机服务实际交付（热素材走 /cached，其余走 /assets/{token}）。
  assert.ok(resource.every(row => /\/(assets|cached)\//.test(new URL(row.name).pathname)));
  const proofPath = await signCurrent(channel);
  await channel.go(press.url + proofPath);
  const read = await until(() => channel.evaluate("document.querySelector('.proof-sheet h1')?.textContent"), '已签交付页');
  assert.match(read, /河岸/);
  const replay = await channel.evaluate("document.querySelector('#replay-link').href");
  await openDesk(channel, replay);
  assert.ok(await startRun(channel));
});

function warmResources() {
  return `(() => {
    const roles = ['style', 'draft', 'hero', 'ornaments'];
    const rows = win.performance.getEntriesByType('resource')
      .filter(row => row.name.includes('/cached/')
        && roles.some(role => new URL(row.name).pathname.endsWith('/' + role)));
    if (!roles.every(role => rows.some(row => new URL(row.name).pathname.endsWith('/' + role)))) return null;
    return rows.map(row => ({
      role: new URL(row.name).pathname.split('/').at(-1),
      name: row.name,
      transfer: row.transferSize,
      encoded: row.encodedBodySize,
      delivery: row.deliveryType
    }));
  })()`;
}

async function startWarmRerun(channel) {
  const prior = await channel.evaluate("document.querySelector('#frames iframe')?.dataset.token");
  await channel.click('#warm');
  const token = await until(() => channel.evaluate(`(() => {
    const frame = document.querySelector('#frames iframe');
    return frame && frame.dataset.role === 'warm' && frame.dataset.token !== ${JSON.stringify(prior ?? '')}
      ? frame.dataset.token : null;
  })()`), '热复轮已开版');
  // 等新框架内四条热素材到齐，避免读到上一轮框架遗留的性能记录。
  // 同一 URL 可能因 preload 与 <img> 各产生一条记录，按名称去重。
  return until(() => channel.evaluate(`(() => {
    const frame = document.querySelector('#frames iframe');
    const win = frame?.contentWindow;
    if (!frame || frame.dataset.token !== ${JSON.stringify(token)} || !frame.contentDocument?.querySelector('#sheet')) return null;
    const roles = ['style', 'draft', 'hero', 'ornaments'];
    const byName = new Map();
    for (const row of win.performance.getEntriesByType('resource')) {
      if (!row.name.includes('/cached/')) continue;
      if (!roles.some(role => new URL(row.name).pathname.endsWith('/' + role))) continue;
      byName.set(row.name, {
        role: new URL(row.name).pathname.split('/').at(-1),
        name: row.name,
        transfer: row.transferSize,
        encoded: row.encodedBodySize
      });
    }
    const rows = [...byName.values()];
    return rows.length === 4 ? { token: ${JSON.stringify(token)}, rows } : null;
  })()`), '热复轮四项素材到齐');
}

test('热复跑在同一浏览器复用未改动素材，配方改动涉及的素材重新取得', async t => {
  const press = await listenPress();
  t.after(press.close);
  const browser = await launchChromium();
  t.after(browser.close);
  const { channel } = browser;

  await openDesk(channel, press.url);
  await selectRecipe(channel, { preset: 'warm' });
  await startRun(channel);
  const first = await inFrame(channel, warmResources(), '首轮四项热素材到齐');
  assert.equal(first.length, 4);
  for (const row of first) {
    assert.match(row.name, /\/cached\/[a-f0-9]{20}\//);
    assert.ok(row.transfer > 0, `首轮 ${row.role} 应实际传输`);
  }
  const firstName = Object.fromEntries(first.map(row => [row.role, row.name]));

  // 原配方热复跑：同一浏览器，四项素材都应命中缓存、不再传输。
  const rerunFrame = await startWarmRerun(channel);
  const rerun = rerunFrame.rows;
  assert.equal(rerun.length, 4);
  for (const row of rerun) {
    assert.equal(row.name, firstName[row.role], `${row.role} 地址应保持稳定`);
    assert.equal(row.transfer, 0, `${row.role} 应命中浏览器缓存而不是重新传输`);
    assert.ok(row.encoded > 0);
  }

  // 改动刊物：样式、稿件、装饰与主图强调色都随刊物变化，四项须重新取得。
  await selectEdition(channel, 'market-bulletin');
  const changedFrame = await startWarmRerun(channel);
  const changed = changedFrame.rows;
  assert.equal(changed.length, 4);
  for (const row of changed) {
    assert.notEqual(row.name, firstName[row.role], `${row.role} 换刊后应取得新素材`);
    assert.ok(row.transfer > 0, `${row.role} 换刊后应重新传输`);
  }

  // 仅调交付节奏（样式延迟）不改变素材内容：四项全部继续命中缓存。
  await channel.evaluate("document.querySelector('#recipe-form').elements.styleDelay.value = 900");
  const retimedFrame = await startWarmRerun(channel);
  const retimed = retimedFrame.rows;
  assert.equal(retimed.length, 4);
  for (const row of retimed) {
    assert.equal(row.transfer, 0, `延迟调整不应使 ${row.role} 重新传输`);
  }

  // 热轮不允许正式存签，只提供另存观察。
  await until(() => channel.evaluate("!document.querySelector('#save-warm').hidden && !document.querySelector('#save-warm').disabled"), '热轮观察按钮可用');
  assert.ok(await channel.evaluate("document.querySelector('#sign').hidden"), '热轮不得显示正式存签按钮');
  await channel.click('#save-warm');
  const observationLink = await until(
    () => channel.evaluate("document.querySelector('#warm-archive .record-link')?.getAttribute('href')"),
    '热轮观察已另存'
  );
  assert.equal(await channel.evaluate("document.querySelector('#archive .placeholder')?.textContent"), '尚无存签');
  await channel.go(press.url + observationLink);
  const banner = await until(() => channel.evaluate("document.querySelector('.warm-banner')?.textContent"), '观察页带非正式冷样标识');
  assert.match(banner, /非正式冷样/);
});
