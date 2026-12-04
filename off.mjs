// Enrichissement des offres avec Open Food Facts (Nutri-Score, Éco-Score, NOVA, ingrédients, nutriments).
//
// Le robot fait la recherche une seule fois par produit, à son rythme, au lieu que chaque
// téléphone interroge Open Food Facts à chaque ouverture de fiche. Les résultats sont gardés
// d'une nuit à l'autre dans off-cache.json : seuls les nouveaux produits sont recherchés.
//
// Règles d'Open Food Facts respectées : User-Agent identifiable, au plus ~10 recherches/minute,
// on attend et on réessaie (sans insister) quand le service répond 429 ou 503.

import { readFile, writeFile, rename } from 'node:fs/promises';

const USER_AGENT = 'CourseoCatalogBot/1.0 (+https://github.com/colinos10/courseo-catalogues)';
const FIELDS = 'code,product_name_fr,product_name,brands,quantity,nutriscore_grade,ecoscore_grade,nova_group,ingredients_text_fr,nutriments';
const DAY = 86_400_000;
const FOUND_TTL = 30 * DAY;      // un produit trouvé est re-vérifié au bout d'un mois
const MISS_TTL = 7 * DAY;        // un produit introuvable est re-cherché au bout d'une semaine
const STOP_WORDS = new Set(['de','du','des','la','le','les','et','au','aux','en','avec','sans','pour','a',
  'format','xxl','pack','lot','offre','promo','special','edition','x','the']);

export const normalize = (text) => String(text ?? '').toLowerCase().normalize('NFD')
  .replace(/\p{M}+/gu, '').replace(/\./g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Mots significatifs : "Lait U.H.T. Format XXL" -> {lait, uht} */
export function tokens(text) {
  return new Set(normalize(text).split(' ').filter(w => w.length >= 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)));
}

export const cacheKey = (offer) => normalize(`${offer.brand ?? ''} | ${offer.name}`);

/**
 * Meilleur produit Open Food Facts pour une offre, ou null.
 * Marque connue : elle doit correspondre, et la moitié des mots du nom au moins.
 * Sans marque : les trois quarts des mots du nom.
 */
export function bestMatch(offer, products) {
  const wanted = tokens(offer.name);
  const wantedBrand = tokens(offer.brand ?? '');
  if (!wanted.size) return null;
  let best = null, bestScore = 0;
  for (const p of products ?? []) {
    const offName = p.product_name_fr || p.product_name;
    if (!offName) continue;
    const offBrands = tokens(p.brands ?? '');
    if (wantedBrand.size && ![...wantedBrand].some(w => offBrands.has(w))) continue;
    const found = new Set([...tokens(offName), ...offBrands]);
    const score = [...wanted].filter(w => found.has(w)).length / wanted.size;
    const threshold = wantedBrand.size ? 0.5 : 0.75;
    if (score >= threshold && score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}

/** Ce qu'on garde d'un produit Open Food Facts (le strict nécessaire pour l'app). */
export function summarize(p) {
  const n = p.nutriments ?? {};
  const num = (k) => (typeof n[k] === 'number' && Number.isFinite(n[k])) ? Math.round(n[k] * 100) / 100 : null;
  const grade = (g) => (typeof g === 'string' && /^[a-e]$/i.test(g)) ? g.toLowerCase() : null;
  return {
    code: p.code || null,
    name: p.product_name_fr || p.product_name || null,
    quantity: p.quantity || null,
    nutriScore: grade(p.nutriscore_grade),
    ecoScore: grade(p.ecoscore_grade),
    novaGroup: [1, 2, 3, 4].includes(p.nova_group) ? p.nova_group : null,
    ingredients: (p.ingredients_text_fr || '').slice(0, 2000) || null,
    energyKcal: num('energy-kcal_100g'), fat: num('fat_100g'), saturatedFat: num('saturated-fat_100g'),
    sugars: num('sugars_100g'), salt: num('salt_100g'), proteins: num('proteins_100g')
  };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** Réponse spéciale : Open Food Facts demande de ralentir → on arrête pour cette nuit. */
export const RATE_LIMITED = Symbol('rate-limited');

/**
 * Client poli : une requête à la fois, 6,5 s entre deux, 15 s maximum par requête, une seule
 * nouvelle tentative (après 5 s) si le réseau coupe. Si Open Food Facts répond 429 (trop de
 * demandes) ou 503 (surchargé), on n'insiste pas : RATE_LIMITED, et on reprendra la nuit suivante.
 */
export function politeClient(fetchImpl = fetch, { gapMs = 6500, wait = sleep, timeoutMs = 15000 } = {}) {
  let last = 0;
  return async function get(url) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const pause = last + gapMs - Date.now();
      if (pause > 0) await wait(pause);
      last = Date.now();
      let response;
      try {
        response = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      } catch { if (attempt === 0) await wait(5000); continue; }
      if (response.status === 429 || response.status === 503) return RATE_LIMITED;
      if (!response.ok) return null;
      try { return await response.json(); } catch { return null; }
    }
    return null; // abandon pour ce produit : on retentera la prochaine fois (rien n'est mis en cache)
  };
}

/**
 * Ajoute `off` aux offres qui correspondent à un produit Open Food Facts.
 * `budget` = nombre maximum de requêtes cette nuit (le reste sera fait les nuits suivantes).
 */
export async function enrichOffers(offers, cache, {
  get, now = Date.now(), budget = 80,
  deadline = Infinity,                 // heure (ms) après laquelle on n'envoie plus de requête
  clock = () => Date.now(),
  log = () => {},                      // une ligne par produit traité (suivi dans les journaux GitHub)
  onProgress = async () => {}          // appelé régulièrement pour enregistrer le travail déjà fait
} = {}) {
  let requests = 0;
  let stopReason = null;               // pourquoi on a arrêté les requêtes avant la fin
  const byBrand = new Map();           // résultats de recherche par marque, partagés entre offres
  const stats = { cached: 0, found: 0, missing: 0, skipped: 0, postponed: 0 };
  const label = (o) => `${o.brand ? o.brand + ' ' : ''}${o.name}`.slice(0, 70);
  const ask = async (url) => {
    if (stopReason) return null;
    if (requests >= budget) { stopReason = 'quota de la nuit atteint'; return null; }
    if (clock() > deadline) { stopReason = 'temps maximum atteint'; return null; }
    requests++;
    const data = await get(url);
    if (data === RATE_LIMITED) { stopReason = 'Open Food Facts demande de ralentir'; log('OFF  ⏸ ' + stopReason + ' : on reprendra la nuit prochaine'); return null; }
    return data;
  };

  for (const [index, offer] of offers.entries()) {
    const key = cacheKey(offer);
    const hit = cache[key];
    const fresh = hit && (now - hit.checkedAt) < (hit.off ? FOUND_TTL : MISS_TTL);
    if (fresh) { if (hit.off) offer.off = hit.off; stats.cached++; continue; }

    const brand = tokens(offer.brand ?? '');
    const name = tokens(offer.name);
    if (!brand.size && name.size < 3) { stats.skipped++; continue; }    // trop vague pour être fiable
    if (stopReason) { if (hit?.off) offer.off = hit.off; stats.postponed++; continue; }

    let candidates = null;
    if (brand.size) {
      const slug = normalize(offer.brand).replace(/ /g, '-');
      if (!byBrand.has(slug)) {
        const data = await ask(`https://world.openfoodfacts.org/api/v2/search?brands_tags=${encodeURIComponent(slug)}&countries_tags_en=france&sort_by=unique_scans_n&page_size=100&fields=${FIELDS}`);
        if (data || !stopReason) byBrand.set(slug, data ? (data.products ?? []) : null);
      }
      candidates = byBrand.get(slug) ?? null;
    }
    let match = candidates ? bestMatch(offer, candidates) : null;
    let answered = candidates !== null;
    if (!match && !stopReason) {
      const data = await ask(`https://world.openfoodfacts.org/cgi/search.pl?search_simple=1&json=1&page_size=20&search_terms=${encodeURIComponent(`${offer.brand ?? ''} ${offer.name}`.trim())}&fields=${FIELDS}`);
      if (data) { answered = true; match = bestMatch(offer, data.products); }
    }
    if (!answered) {                                                       // service muet : on garde l'ancien résultat
      if (hit?.off) offer.off = hit.off;
      stats.postponed++;
      log(`OFF ${index + 1}/${offers.length} · ${label(offer)} → pas de réponse, reporté`);
      continue;
    }

    const off = match ? summarize(match) : null;
    cache[key] = { off, checkedAt: now };
    if (off) { offer.off = off; stats.found++; } else stats.missing++;
    log(`OFF ${index + 1}/${offers.length} · ${label(offer)} → ` +
      (off ? `trouvé « ${off.name} » (Nutri-Score : ${off.nutriScore?.toUpperCase() ?? 'non noté'})` : 'introuvable'));
    if ((stats.found + stats.missing) % 10 === 0) await onProgress();     // sauvegarde tous les 10 produits
  }
  return { requests, stopReason, ...stats };
}

/** Cache sur disque, nettoyé des entrées de plus de 90 jours. */
export async function loadCache(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return {}; }
}
export async function saveCache(path, cache, now = Date.now()) {
  const kept = Object.fromEntries(Object.entries(cache).filter(([, v]) => now - v.checkedAt < 90 * DAY));
  const tmp = path + '.tmp';
  await writeFile(tmp, JSON.stringify(kept, null, 1) + '\n');
  await rename(tmp, path);
}
