import assert from 'node:assert/strict';
import { test } from 'node:test';
import { materialFor } from '../delivery/materials.mjs';
import { profile, declaredPriority, placementPlan } from '../profiles/plans.mjs';
import { registerWarmMaterials, resolveAssetUrl, lookupWarmMaterial } from '../delivery/warm.mjs';
import { createProof, createObservation } from '../press/record.mjs';
import { Archive } from '../press/archive.mjs';
import { listenPress } from '../server/app.mjs';

test('刊物配方给出带边界的本机交付条件', () => {
  const narrow = profile({ preset: 'narrow', intent: 'artwork' });
  assert.equal(narrow.paper, 'narrow');
  assert.equal(narrow.heroDelay, 850);
  assert.equal(declaredPriority(narrow.intent, 'hero'), 'high');
  assert.throws(() => profile({ slots: 0 }), RangeError);
  assert.equal(placementPlan(profile({ preset: 'shared' })).length, 2);
});

test('自有图稿提供实际尺寸和指定样式类型', () => {
  const recipe = profile({ preset: 'narrow' });
  const image = materialFor(recipe, 'hero', 'hero-narrow');
  assert.equal(image.contentType, 'image/svg+xml; charset=utf-8');
  assert.match(image.parts[0].toString(), /width="360" height="480"/);
  assert.match(materialFor(recipe, 'style', '').parts[0].toString(), /--editorial-accent/);
});

test('存签归档按值持有证据并有正常查阅入口', () => {
  const archive = new Archive();
  const entry = {
    id: 'proof-native',
    token: 'native1',
    savedAt: new Date().toISOString(),
    composition: { masthead: '样刊', title: '本机签样' },
    selection: { plan: '试印', paperLabel: '宽版', mode: 'single' }
  };
  archive.save(entry);
  entry.composition.title = '另一条';
  assert.equal(archive.open('proof-native').composition.title, '本机签样');
  assert.equal(archive.list()[0].token, 'native1');
});

test('回环 HTTP 入口交付真实正文并记下服务器时序', async t => {
  const press = await listenPress();
  t.after(press.close);
  const page = await fetch(press.url);
  assert.match(await page.text(), /首屏印务室/);
  const created = await fetch(`${press.url}/api/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ draftDelay: 60 })
  });
  assert.equal(created.status, 201);
  const run = await created.json();
  const received = await fetch(`${press.url}/assets/${run.token}/draft`);
  assert.match(received.headers.get('server-timing'), /wait;dur=60/);
  assert.match(await received.text(), /press:draft/);
  const ledger = await fetch(`${press.url}/api/runs/${run.token}/ledger`).then(response => response.json());
  assert.equal(ledger.records[0].role, 'draft');
  assert.ok(ledger.records[0].completed >= ledger.records[0].dispatched + 55);
});

test('热素材按内容签名寻址：配方未变地址相同，刊物或纸幅改动地址变化', () => {
  const first = profile({ preset: 'warm' });
  const again = profile({ preset: 'warm' });
  const otherEdition = profile({ preset: 'warm', edition: 'market-bulletin' });
  registerWarmMaterials(first);
  const styleUrl = resolveAssetUrl({ token: 't1', recipe: first }, 'style');
  const sameUrl = resolveAssetUrl({ token: 't2', recipe: again }, 'style');
  assert.match(styleUrl, /^\/cached\/[a-f0-9]{20}\/style$/);
  assert.equal(styleUrl, sameUrl);
  assert.notEqual(
    styleUrl,
    resolveAssetUrl({ token: 't3', recipe: otherEdition }, 'style')
  );
  // 延迟只影响交付节奏、不改变素材内容，签名地址必须保持稳定。
  const slower = profile({ preset: 'warm', styleDelay: 800 });
  assert.equal(
    resolveAssetUrl({ token: 't4', recipe: slower }, 'style'),
    styleUrl
  );
  // 主图内容随 variant 变化：宽图与窄图签名不同。
  assert.notEqual(
    resolveAssetUrl({ token: 't5', recipe: first }, 'hero', 'hero-narrow'),
    resolveAssetUrl({ token: 't6', recipe: first }, 'hero', 'hero-wide')
  );
  // 非可复用角色仍按轮次 token 交付。
  assert.equal(resolveAssetUrl({ token: 't7', recipe: first }, 'annex'), '/assets/t7/annex');
  const signature = styleUrl.split('/')[2];
  assert.equal(lookupWarmMaterial(signature).role, 'style');
});

test('热素材稳定地址给出强缓存与 ETag，条件请求返回 304', async t => {
  const press = await listenPress();
  t.after(press.close);
  const created = await fetch(`${press.url}/api/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preset: 'warm' })
  }).then(response => response.json());
  const preview = await fetch(`${press.url}/preview/${created.token}`);
  assert.match(await preview.text(), /\/cached\/[a-f0-9]{20}\/style/);
  const url = resolveAssetUrl(created, 'style');
  const first = await fetch(`${press.url}${url}`);
  assert.equal(first.status, 200);
  assert.match(first.headers.get('cache-control'), /immutable/);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  const revalidated = await fetch(`${press.url}${url}`, {
    headers: { 'If-None-Match': etag }
  });
  assert.equal(revalidated.status, 304);
  // 缓存素材不经过交付线路，台账中没有记录。
  const ledger = await fetch(`${press.url}/api/runs/${created.token}/ledger`).then(response => response.json());
  assert.deepEqual(ledger.records, []);
});

function traceFor(run) {
  return {
    at: 120,
    readableAt: 40,
    geometry: { width: 980, height: 640 },
    document: { headline: '标题', deck: '副题', lead: '导语', body: [], annex: null },
    resourceTime: []
  };
}

test('热轮不能存正式冷样，只能另存观察且不覆盖冷样', () => {
  const warmRun = { mode: 'warm', token: 'warm1', recipe: profile({ preset: 'warm' }), lanes: { snapshot: () => ({ records: [] }) } };
  const coldRun = { mode: 'single', token: 'cold1', recipe: profile({}), lanes: { snapshot: () => ({ records: [] }) } };
  assert.throws(() => createProof({ run: warmRun, trace: traceFor(warmRun) }), /正式冷样/);
  const observation = createObservation({ run: warmRun, trace: traceFor(warmRun) });
  assert.equal(observation.kind, 'observation');
  assert.match(observation.id, /^obs-/);
  const proof = createProof({ run: coldRun, trace: traceFor(coldRun) });
  assert.equal(proof.kind ?? 'proof', 'proof');
  const archive = new Archive();
  archive.save(proof);
  archive.save(observation);
  archive.save(createObservation({ run: warmRun, trace: traceFor(warmRun) }));
  const cold = archive.list().filter(entry => entry.kind !== 'observation');
  const warm = archive.list().filter(entry => entry.kind === 'observation');
  assert.equal(cold.length, 1);
  assert.equal(warm.length, 2);
  assert.equal(cold[0].id, proof.id);
  assert.ok(!warm.some(entry => entry.id === proof.id));
});
