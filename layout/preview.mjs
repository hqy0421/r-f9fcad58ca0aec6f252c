import { editions, papers, roleLabel } from '../profiles/catalog.mjs';
import { declaredPriority, placementPlan } from '../profiles/plans.mjs';
import { resolveAssetUrl } from '../delivery/warm.mjs';
import { documentShell, escapeHtml, jsonData } from './markup.mjs';

function resourceHead(recipe, run) {
  const addFoundation = recipe.preset === 'queue'
    ? `<script src="${resolveAssetUrl(run, 'foundation')}" async></script>`
    : '';
  const earlyStyle = recipe.preset === 'tail'
    ? `<link rel="preload" as="style" href="${resolveAssetUrl(run, 'style')}" fetchpriority="high">`
    : '';
  return `
  <script>
    window.pressEvents = [];
    for (const name of ['draft', 'foundation']) {
      document.addEventListener('press:' + name, event => {
        window.pressEvents.push({ name, detail: event.detail });
      });
    }
  </script>
  ${addFoundation}
  ${earlyStyle}
  <link rel="preload" as="image" href="${resolveAssetUrl(run, 'hero', 'hero-wide')}">
  <link id="edition-style" rel="stylesheet" href="${resolveAssetUrl(run, 'style')}"
    media="print" onload="this.media='all';document.documentElement.dataset.styleReady='yes'">
  <script src="${resolveAssetUrl(run, 'draft')}" async fetchpriority="${declaredPriority(recipe.intent, 'draft')}"></script>
  `;
}

function coverMarkup(recipe, run, edition) {
  const priority = declaredPriority(recipe.intent, 'hero');
  const cover = resolveAssetUrl(run, 'hero', 'hero-wide');
  const narrow = resolveAssetUrl(run, 'hero', 'hero-narrow');
  return `
    <figure class="cover" data-placement="front-cover">
      <picture>
        <source id="narrow-source" media="(max-width: 560px)" srcset="${narrow}">
        <img id="cover-art" src="${cover}" width="960" height="360" alt="${escapeHtml(edition.imageLabel)}"
          fetchpriority="${priority}" decoding="async">
      </picture>
      <figcaption>${escapeHtml(edition.caption)}</figcaption>
    </figure>
  `;
}

function sharedMarkup(recipe, run, edition) {
  if (recipe.preset !== 'shared') {
    return '';
  }
  const { image, imageWidth, imageHeight } = papers[recipe.paper];
  return `
    <figure class="inset" data-placement="route-inset">
      <div class="inset-crop">
        <img id="inset-art" src="${resolveAssetUrl(run, 'inset', image)}" width="${imageWidth}" height="${imageHeight}"
          alt="${escapeHtml(edition.insetLabel)}" decoding="async">
      </div>
      <figcaption>${escapeHtml(edition.insetLabel)}</figcaption>
    </figure>
  `;
}

function annexMarkup(recipe, run, edition) {
  if (recipe.preset !== 'annex') {
    return '';
  }
  return `
    <details class="annex-sheet" id="annex">
      <summary id="annex-toggle">${escapeHtml(edition.annexTitle)}</summary>
      <div class="annex-content">
        <p id="annex-lead" aria-live="polite">正在交付附版稿件。</p>
        <img id="annex-art" src="${resolveAssetUrl(run, 'annex-image')}" width="480" height="120"
          alt="${escapeHtml(edition.annexTitle)}示意图">
      </div>
    </details>
  `;
}

function copyMarkup(edition, recipe) {
  const waiting = recipe.preset === 'excerpt';
  return `
    <header class="reading" id="reading">
      <div class="edition-kicker">首屏校样</div>
      <h1 id="headline">${escapeHtml(edition.heading)}</h1>
      <p class="deck" id="deck">${escapeHtml(edition.deck)}</p>
      <p id="lead" data-copy="${waiting ? 'pending' : 'initial'}">${waiting ? '稿件交付中' : escapeHtml(edition.lead)}</p>
    </header>
  `;
}

export function renderPreview(run) {
  const { token, recipe, parentToken } = run;
  const edition = editions[recipe.edition];
  const { paper, preset } = recipe;
  return documentShell({
    title: `${edition.name} — 排版预览`,
    styles: ['/app/layout/sheet.css'],
    bodyClass: 'preview',
    head: resourceHead(recipe, run),
    module: '/app/layout/sheet.mjs',
    body: `
<main class="sheet" id="sheet" data-paper="${paper}" data-preset="${preset}">
  <div class="masthead">
    <div><strong>${escapeHtml(edition.name)}</strong><small>${escapeHtml(edition.line)}</small></div>
    <span id="edition-revision">初稿</span>
  </div>
  ${copyMarkup(edition, recipe)}
  ${coverMarkup(recipe, run, edition)}
  <section class="body-copy" id="body-copy" aria-label="正文续文"></section>
  ${sharedMarkup(recipe, run, edition)}
  ${annexMarkup(recipe, run, edition)}
  <div class="rule-marker">
    <img src="${resolveAssetUrl(run, 'ornaments')}" width="460" height="18" alt="排版刻尺"
      fetchpriority="${declaredPriority(recipe.intent, 'ornaments')}">
  </div>
  <p class="folio">印务室电子样张 · 本机校核</p>
</main>
${jsonData('preview-recipe', {
  token,
  parentToken,
  mode: run.mode,
  recipe,
  assetUrls: {
    annex: resolveAssetUrl(run, 'annex'),
    revise: resolveAssetUrl(run, 'revise'),
    urgent: resolveAssetUrl(run, 'urgent'),
    retryHero: resolveAssetUrl(run, 'hero', 'retry')
  },
  placements: placementPlan(recipe),
  materialLabels: Object.fromEntries(['style', 'hero', 'draft', 'annex', 'ornaments'].map(role => [role, roleLabel(role)]))
})}
`
  });
}
