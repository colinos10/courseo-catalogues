// Liste des supermarchés autour d'un point, depuis OpenStreetMap (API Overpass) → magasins.json.
//
// Mise à jour au plus une fois par semaine : les magasins changent rarement, et Overpass est un
// service gratuit et partagé dont il faut ménager les serveurs.

import { readFile, writeFile, rename } from 'node:fs/promises';
import { storeId as catalogStoreId } from './common.mjs';

// Plusieurs serveurs Overpass publics : si le principal est saturé, on essaie le suivant.
const OVERPASS_SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
const USER_AGENT = 'CourseoCatalogBot/1.0 (+https://github.com/colinos10/courseo-catalogues)';
const WEEK = 7 * 86_400_000;

/** Enseigne d'un magasin OpenStreetMap → identifiant utilisé dans l'app (ou null si enseigne non suivie). */
export function osmStoreId(tags = {}) {
  for (const text of [tags.brand, tags.name, tags.operator]) {
    if (!text) continue;
    const n = String(text).normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (n.startsWith('monop')) return 'monoprix';                                   // Monop', Monoprix
    if (/^(super|hyper)?u(express)?$/.test(n) || n.startsWith('uexpress') || n.startsWith('superu') || n.startsWith('hyperu')) return 'superu';
    if (n.includes('grandfrais')) return 'grandfrais';
    const id = catalogStoreId(String(text));
    if (id) return id;
  }
  return null;
}

/** Requête Overpass : supermarchés, supérettes et magasins de surgelés (Picard) dans un rayon (mètres) autour du point. */
export function overpassQuery(lat, lng, radius) {
  return `[out:json][timeout:60];
(
  node["shop"~"^(supermarket|convenience|frozen_food)$"](around:${radius},${lat},${lng});
  way["shop"~"^(supermarket|convenience|frozen_food)$"](around:${radius},${lat},${lng});
);
out center tags;`;
}

/** Réponse Overpass → magasins de nos enseignes, avec adresse et horaires. */
export function parseOverpass(data) {
  const out = [];
  for (const el of data?.elements ?? []) {
    const tags = el.tags ?? {};
    const storeId = osmStoreId(tags);
    if (!storeId) continue;
    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;
    const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
    const city = [tags['addr:postcode'], tags['addr:city']].filter(Boolean).join(' ');
    out.push({
      id: `${el.type}/${el.id}`,
      storeId,
      name: tags.name || tags.brand || storeId,
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      address: [street, city].filter(Boolean).join(', ') || null,
      openingHours: tags.opening_hours || null
    });
  }
  return out.sort((a, b) => a.storeId.localeCompare(b.storeId) || a.name.localeCompare(b.name));
}

/** Met à jour magasins.json si le fichier a plus d'une semaine (ou n'existe pas). */
export async function updateStores({
  path = 'magasins.json', lat = 48.8558, lng = 2.3494, radius = 2500, label = 'Paris 75003',
  fetchImpl = fetch, now = new Date(), force = false, servers = OVERPASS_SERVERS
} = {}) {
  let previous = null;
  try { previous = JSON.parse(await readFile(path, 'utf8')); } catch { /* premier passage */ }
  const sameArea = previous && previous.center?.lat === lat && previous.center?.lng === lng && previous.radius === radius;
  if (!force && sameArea && now - new Date(previous.generatedAt) < WEEK) {
    return { updated: false, reason: 'à jour (moins d’une semaine)', count: previous.stores?.length ?? 0 };
  }
  const errors = [];
  let data = null;
  for (const server of servers) {
    try {
      const response = await fetchImpl(server, {
        method: 'POST',
        headers: { 'user-agent': USER_AGENT, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: 'data=' + encodeURIComponent(overpassQuery(lat, lng, radius)),
        signal: AbortSignal.timeout(90000)
      });
      if (!response.ok) { errors.push(`${new URL(server).host} HTTP ${response.status}`); continue; }
      data = await response.json();
      break;
    } catch (e) {
      errors.push(`${new URL(server).host} : ${e.message}`);
    }
  }
  if (!data) return { updated: false, reason: 'Overpass indisponible (' + errors.join(' ; ') + ')', count: previous?.stores?.length ?? 0 };
  const stores = parseOverpass(data);
  if (!stores.length && previous?.stores?.length) {
    return { updated: false, reason: 'réponse vide, ancienne liste conservée', count: previous.stores.length };
  }
  const feed = {
    schemaVersion: 1, generatedAt: now.toISOString(), locationLabel: label,
    center: { lat, lng }, radius,
    attribution: '© les contributeurs d’OpenStreetMap (ODbL)',
    stores
  };
  const tmp = path + '.tmp';
  await writeFile(tmp, JSON.stringify(feed, null, 1) + '\n');
  await rename(tmp, path);
  return { updated: true, count: stores.length };
}
