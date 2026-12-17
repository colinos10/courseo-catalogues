// Fonctions partagées par scraper.mjs et stores.mjs.
// (Fichier séparé pour éviter une importation circulaire : scraper.mjs charge stores.mjs pendant son exécution.)

export const stores = [
  ['carrefour','Carrefour','https://www.carrefour.fr/catalogues'],
  ['leclerc','E.Leclerc','https://www.e.leclerc/catalogue'],
  ['intermarche','Intermarché','https://www.intermarche.com/catalogues'],
  ['auchan','Auchan','https://www.auchan.fr/catalogue/'],
  ['lidl','Lidl','https://www.lidl.fr/c/catalogues-en-ligne/s10017753'],
  ['aldi','ALDI','https://www.aldi.fr/catalogue.html'],
  ['superu','Magasins U','https://www.coursesu.com/catalogues'],
  ['monoprix','Monoprix','https://www.monoprix.fr/'],
  ['franprix','Franprix','https://www.franprix.fr/'],
  ['biocoop','Biocoop','https://www.biocoop.fr/'],
  ['grandfrais','Grand Frais','https://www.grandfrais.com/'],
  // G20 : pas de catalogue sur un site officiel exploitable ; on passe par la page de l'enseigne sur Bonial
  ['g20','G20','https://www.bonial.fr/Enseignes/Supermarches-G20'],
  // Picard (surgelés) : catalogues et promos via sa page Bonial
  ['picard','Picard','https://www.bonial.fr/Enseignes/Picard'],
  // Autres enseignes suivies via leur page Bonial (pas de catalogue exploitable sur leur site)
  ['netto','Netto','https://www.bonial.fr/Enseignes/Netto'],
  ['casino','Casino','https://www.bonial.fr/Enseignes/Casino-Supermarche'],
  ['leaderprice','Leader Price','https://www.bonial.fr/Enseignes/Leader-Price'],
  ['naturalia','Naturalia','https://www.bonial.fr/Enseignes/Naturalia'],
  ['lavieclaire','La Vie Claire','https://www.bonial.fr/Enseignes/La-Vie-Claire'],
].map(([id,name,url])=>({id,name,url}));
export const clean=s=>String(s??'').replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#(?:x([0-9a-f]+)|(\d+));/gi,(_,hex,decimal)=>{const n=parseInt(hex??decimal,hex?16:10);return n>=0&&n<=0x10ffff?String.fromCodePoint(n):'';}).replace(/\s+/g,' ').trim();

export function storeId(name) {
  const n=clean(name).normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,'');
  if(n.includes('leclerc')) return 'leclerc';
  if(n.includes('superu')||n.includes('systemeu')||n.includes('magasinsu')) return 'superu';
  if(n.includes('grandfrais')) return 'grandfrais';
  if(n.includes('leaderprice')) return 'leaderprice';
  return stores.find(s=>n.includes(s.id))?.id??null;
}
