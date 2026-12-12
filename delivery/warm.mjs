import { createHash } from 'node:crypto';
import { materialFor } from './materials.mjs';

// 热复跑可在同一浏览器内复用的素材角色；其余素材仍按轮次交付。
export const warmRoles = Object.freeze(['style', 'draft', 'hero', 'ornaments']);

const heroVariants = Object.freeze(['hero-wide', 'hero-narrow', 'retry']);

// 进程内素材库：内容签名 -> 素材。签名只取决于素材字节，
// 同一浏览器热复跑时，未改动的素材会得到完全相同的稳定地址并命中缓存。
const store = new Map();
const storeCap = 400;

function contentSignature(material) {
  const hash = createHash('sha256');
  for (const part of material.parts) {
    hash.update(part);
  }
  return hash.digest('hex').slice(0, 20);
}

export function isWarmRole(role) {
  return warmRoles.includes(role);
}

function variantsFor(role) {
  return role === 'hero' ? heroVariants : [''];
}

// 登记一轮预览可能请求的全部可复用素材，返回 角色+变体 -> 稳定地址。
export function registerWarmMaterials(recipe) {
  const paths = new Map();
  for (const role of warmRoles) {
    for (const variant of variantsFor(role)) {
      const material = materialFor(recipe, role, variant);
      if (!material || material.status !== 200) {
        continue;
      }
      const signature = contentSignature(material);
      if (!store.has(signature) && store.size >= storeCap) {
        const oldest = store.keys().next().value;
        store.delete(oldest);
      }
      store.set(signature, material);
      paths.set(`${role}|${variant}`, warmAssetPath(signature, role, variant));
    }
  }
  return paths;
}

export function lookupWarmMaterial(signature) {
  return store.get(signature) ?? null;
}

export function warmAssetPath(signature, role, variant = '') {
  const suffix = variant ? `?variant=${encodeURIComponent(variant)}` : '';
  return `/cached/${signature}/${role}${suffix}`;
}

// 预览页取素材地址：可复用素材走内容签名稳定地址，其余仍走本轮 token 地址。
export function resolveAssetUrl(run, role, variant = '') {
  if (isWarmRole(role)) {
    const material = materialFor(run.recipe, role, variant);
    if (material && material.status === 200) {
      return warmAssetPath(contentSignature(material), role, variant);
    }
  }
  const suffix = variant ? `?variant=${encodeURIComponent(variant)}` : '';
  return `/assets/${run.token}/${role}${suffix}`;
}
