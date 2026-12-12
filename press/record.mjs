import { randomBytes } from 'node:crypto';
import { clonePlain, proofId } from './validation.mjs';
import { editionCopy, editions, papers } from '../profiles/catalog.mjs';
import { placementPlan, profile, recipeLabel } from '../profiles/plans.mjs';

function labeledTime(milliseconds) {
  return Number.isFinite(milliseconds) ? Math.max(0, Math.round(milliseconds)) : null;
}

export function eligibility(run, trace) {
  const due = run.recipe.windowMs;
  const elapsed = labeledTime(trace?.at);
  const readable = labeledTime(trace?.readableAt);
  const conditions = [
    {
      id: 'capture',
      pass: elapsed !== null,
      detail: elapsed !== null ? '已收到排版观测' : '等待排版观测'
    },
    {
      id: 'first-read',
      pass: readable !== null && readable <= due,
      detail: readable === null ? '未见标题' : `首读 ${readable} ms / 窗口 ${due} ms`
    }
  ];
  return {
    allow: conditions.every(condition => condition.pass),
    conditions,
    elapsed,
    readable
  };
}

function archiveResources(trace, server) {
  const completed = (trace.resourceTime ?? []).slice(0, 80);
  const recordedNames = new Set(completed.map(row => row.name));
  return {
    browser: completed,
    local: server.records.filter(record => recordedNames.has(record.path)),
    shifts: (trace.shifts ?? []).slice(0, 40),
    paint: trace.paint,
    recorded: completed.length
  };
}

function archivePlacements(recipe) {
  const byAsset = new Map();
  for (const position of placementPlan(recipe)) {
    if (!byAsset.has(position.asset)) {
      byAsset.set(position.asset, position);
    }
  }
  return [...byAsset.values()];
}

function archiveCopy(run, sample) {
  const { recipe } = run;
  const edition = editions[recipe.edition];
  const revision = sample.revision;
  const saved = editionCopy(recipe.edition, revision);
  return {
    masthead: edition.name,
    title: saved.title,
    deck: edition.deck,
    lead: saved.lead,
    blocks: edition.blocks,
    revision,
    stock: edition.paper,
    accent: edition.accent
  };
}

function replayRecipe(recipe) {
  const { intent, ...selection } = recipe;
  return profile(selection);
}

function buildRecord({ run, trace, kind, savedAt }) {
  const recipe = run.recipe;
  const validation = eligibility(run, trace);
  const delivery = run.lanes.snapshot();
  const base = {
    id: proofId(recipe.edition),
    savedAt,
    kind,
    token: run.token,
    edition: recipe.edition,
    recipe,
    selection: {
      paperLabel: papers[recipe.paper].label,
      plan: recipeLabel(recipe),
      mode: run.mode,
      cutoffAt: validation.elapsed
    },
    validation,
    replay: replayRecipe(recipe),
    composition: archiveCopy(run, trace),
    placements: archivePlacements(recipe),
    resources: archiveResources(trace, delivery),
    geometry: trace.geometry
  };
  if (kind === 'observation') {
    base.id = `obs-${recipe.edition}-${randomBytes(4).toString('hex')}`;
  }
  return clonePlain(base);
}

export function createProof({ run, trace, savedAt = new Date().toISOString() }) {
  if (run.mode === 'warm') {
    const error = new Error('热轮仅供编辑看版与另存观察，正式冷样必须来自实际冷轮');
    error.status = 409;
    throw error;
  }
  const validation = eligibility(run, trace);
  if (!validation.allow) {
    const error = new Error('当前收样未达签样条件');
    error.status = 409;
    throw error;
  }
  if (!trace.document || !trace.geometry) {
    const error = new Error('收样缺少版面或稿件');
    error.status = 400;
    throw error;
  }
  return buildRecord({ run, trace, kind: 'proof', savedAt });
}

// 热轮观察：可另存查阅，但不是正式冷样，也不会覆盖任何已签冷样。
export function createObservation({ run, trace, savedAt = new Date().toISOString() }) {
  if (!trace.document || !trace.geometry) {
    const error = new Error('收样缺少版面或稿件');
    error.status = 400;
    throw error;
  }
  return buildRecord({ run, trace, kind: 'observation', savedAt });
}

export function compactProof(proof) {
  return {
    id: proof.id,
    kind: proof.kind ?? 'proof',
    token: proof.token,
    savedAt: proof.savedAt,
    name: proof.composition.masthead,
    title: proof.composition.title,
    paper: proof.selection.paperLabel,
    mode: proof.selection.mode,
    plan: proof.selection.plan
  };
}
