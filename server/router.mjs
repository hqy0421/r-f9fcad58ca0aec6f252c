import { createHash } from 'node:crypto';
import { editions } from '../profiles/catalog.mjs';
import { declaredPriority, profile } from '../profiles/plans.mjs';
import { materialFor } from '../delivery/materials.mjs';
import { lookupWarmMaterial, registerWarmMaterials } from '../delivery/warm.mjs';
import { renderPreview } from '../layout/preview.mjs';
import { renderDesk } from '../workspace/shell.mjs';
import { renderPrint } from '../press/print.mjs';
import { createObservation, createProof, eligibility } from '../press/record.mjs';
import { problem, validateTrace } from '../press/validation.mjs';
import { html, inputJson, json, send, serveModule } from './http.mjs';
import { publicRun } from './runs.mjs';

const paperMaterials = new Set(['hero-wide', 'hero-narrow']);

function showMaterial(response, edition, variant) {
  if (!Object.hasOwn(editions, edition) || !paperMaterials.has(variant)) {
    throw problem('未找到可打印素材', 404);
  }
  const material = materialFor(profile({ edition }), 'hero', variant);
  send(response, 200, material.contentType, Buffer.concat(material.parts));
}

function deliverAsset(response, runs, url, token, role) {
  const run = runs.get(token);
  const variant = url.searchParams.get('variant') ?? '';
  const material = materialFor(run.recipe, role, variant);
  if (!material) {
    throw problem('此轮没有该印务素材', 404);
  }
  run.lanes.add(response, material, {
    priority: declaredPriority(run.recipe.intent, role),
    variant,
    path: url.pathname + url.search
  });
}

// 热复跑素材按内容签名寻址：同一浏览器里内容未变的素材直接命中缓存，
// 配方改动引起内容变化时签名改变，浏览器自然重新取得。
function deliverWarmAsset(request, response, signature, role) {
  const material = lookupWarmMaterial(signature);
  if (!material || material.role !== role) {
    throw problem('热素材已不可用，请重新试跑', 404);
  }
  const body = Buffer.concat(material.parts);
  const tag = `"${createHash('sha256').update(body).digest('base64url')}"`;
  if (request.headers['if-none-match'] === tag) {
    response.writeHead(304, {
      'Cache-Control': 'private, max-age=86400, immutable',
      ETag: tag
    });
    response.end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': material.contentType,
    'Content-Length': body.length,
    'Cache-Control': 'private, max-age=86400, immutable',
    ETag: tag
  });
  response.end(body);
}

async function handleRuns(request, response, path, services) {
  const { runs, archive } = services;
  const [token, action] = path;
  const method = request.method;
  if (!token && method === 'POST') {
    const run = runs.create(await inputJson(request));
    json(response, 201, publicRun(run));
    return;
  }
  if (action === 'ledger' && method === 'GET') {
    json(response, 200, runs.get(token).lanes.snapshot());
    return;
  }
  if (action === 'intent' && method === 'POST') {
    const { intent } = await inputJson(request);
    json(response, 200, runs.move(token, intent));
    return;
  }
  if (action === 'eligibility' && method === 'POST') {
    const { trace } = await inputJson(request);
    json(response, 200, eligibility(runs.get(token), validateTrace(trace)));
    return;
  }
  if (action === 'observations' && method === 'POST') {
    const { trace } = await inputJson(request);
    const run = runs.get(token);
    const observation = createObservation({ run, trace: validateTrace(trace) });
    json(response, 201, archive.save(observation));
    return;
  }
  throw problem('未知试跑操作', 404);
}

async function handleProofs(request, response, id, { archive, runs }) {
  const method = request.method;
  if (!id && method === 'GET') {
    json(response, 200, archive.list());
    return;
  }
  if (!id && method === 'POST') {
    const { token, trace } = await inputJson(request);
    const run = runs.get(token);
    const proof = createProof({ run, trace: validateTrace(trace) });
    json(response, 201, archive.save(proof));
    return;
  }
  if (id && method === 'GET') {
    json(response, 200, archive.open(id));
    return;
  }
  throw problem('未知签样操作', 404);
}

export async function route(request, response, services) {
  const { runs, archive, dist } = services;
  const url = new URL(request.url, 'http://127.0.0.1');
  const parts = url.pathname.split('/').filter(Boolean);
  const [area, id, action] = parts;
  if (area === 'api' && id === 'runs') {
    return handleRuns(request, response, parts.slice(2), services);
  }
  if (area === 'api' && id === 'proofs') {
    return handleProofs(request, response, action, services);
  }
  if (request.method !== 'GET') {
    throw problem('此入口仅供查看', 405);
  }
  switch (area) {
    case undefined:
      html(response, renderDesk());
      return;
    case 'preview': {
      const run = runs.get(id);
      registerWarmMaterials(run.recipe);
      html(response, renderPreview(run));
      return;
    }
    case 'proofs':
      html(response, renderPrint(archive.open(id)));
      return;
    case 'paper-material':
      showMaterial(response, id, action);
      return;
    case 'cached':
      deliverWarmAsset(request, response, id, action);
      return;
    case 'assets':
      deliverAsset(response, runs, url, id, action);
      return;
    case 'app':
      await serveModule(dist, parts.slice(1), response);
      return;
    case 'favicon.ico':
      send(response, 204, 'text/plain', '');
      return;
    default:
      throw problem('印务室没有这个入口', 404);
  }
}
