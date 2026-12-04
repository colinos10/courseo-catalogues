import { readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { stores, clean, storeId } from './common.mjs';
export { stores, storeId } from './common.mjs';

const domains=['bonial.fr','carrefour.fr','e.leclerc','leclerc.fr','intermarche.com','auchan.fr','lidl.fr','aldi.fr','coursesu.com','magasins-u.com','monoprix.fr','franprix.fr','biocoop.fr','grandfrais.com'];
export function allowed(raw) {
  try { const u=new URL(raw); return u.protocol==='https:' && !u.username && !u.password && (!u.port || u.port==='443') && domains.some(d=>u.hostname===d||u.hostname.endsWith('.'+d)); } catch { return false; }
}
const date=value=> {
  const text=String(value??'');if(!/^\d{4}-\d{2}-\d{2}/.test(text)||Number.isNaN(Date.parse(text)))return null;
  return text.length===10?text:new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(text));
};
function entry(store,title,url,from,to,source) {
  if(!store||!allowed(url)) return null;
  return {id:createHash('sha256').update(store+'|'+url).digest('hex').slice(0,32),storeId:store,title:clean(title).slice(0,150)||'Catalogue',url,validFrom:date(from),validUntil:date(to),source,stale:false};
}

/**
 * "Du 01/12 au 13/12/2026" or "Du 03/12 au 09/12" (no year, as on Lidl) -> ISO dates.
 * Without a year, the end date is the next occurrence within six months of `now`.
 */
export function periodFromTitle(title,now=new Date()) {
  const m=String(title).match(/du\s+(\d{2})\/(\d{2})\s+au\s+(\d{2})\/(\d{2})(?:\/(\d{4}))?/i);
  if(!m) return [null,null];
  const [,d1,m1,d2,m2,y]=m;
  let toYear=y?Number(y):now.getUTCFullYear();
  if(!y && Number(m2)<now.getUTCMonth()+1-6) toYear+=1;
  const fromYear=Number(m1)>Number(m2)?toYear-1:toYear;
  return [`${fromYear}-${m1}-${d1}`,`${toYear}-${m2}-${d2}`];
}

/** Parse data as JSON/HTML only. No eval, browser scripts or synthetic products. */
export function parseDocument(html,url,forcedStore=null) {
  const result=[];
  for(const match of html.matchAll(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data=JSON.parse(match[1]); } catch { continue; }
    const info=data.props?.pageProps?.pageInformation;
    if(info?.brochures && new URL(url).hostname.endsWith('bonial.fr')) {
      for(const b of [...(info.brochures.viewer??[]),...(info.brochures.publisher??[])]) {
        if(b.type!=='BROCHURE' || !b.contentId)continue;
        const id=storeId(b.publisher?.name);
        if(forcedStore && id!==forcedStore)continue;
        const item=entry(id,b.title,url,b.validFrom,b.validUntil,url);
        if(item)result.push({...item,id:createHash('sha256').update(id+'|'+b.contentId).digest('hex').slice(0,32),linkType:'sourcePage'});
      }
    }
    let visited=0;
    function walk(value,depth=0) {
      if(!value||typeof value!=='object'||depth>20||++visited>20000) return;
      if(!Array.isArray(value)) {
        const name=value.publisherName??value.retailerName??value.publisher?.name;
        const link=value.publishedUrl??value.pdfUrl??value.catalogueUrl;
        if(link&&(name||forcedStore)) {
          const id=storeId(name)??forcedStore;
          const item=entry(id,value.title??`Catalogue ${name??id}`,new URL(link,url).href,value.validFrom??value.startDate,value.validUntil??value.validTo??value.endDate,url);
          if(item) result.push(item);
        }
      }
      for(const child of Object.values(value)) walk(child,depth+1);
    }
    walk(data);
  }
  for(const match of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let link; try { link=new URL(clean(match[1]),url); } catch { continue; }
    // Generic landing pages are fallbacks, never claimed to be an extracted edition.
    if(!/\.pdf$/i.test(link.pathname) && !/\/(?:brochures|catalogue)\/[\w-]{6,}/i.test(link.pathname) && !(forcedStore==='lidl' && /\/l\/catalogue-de-la-semaine\//.test(link.pathname))) continue;
    if(link.href===url) continue;
    if(forcedStore==='auchan' && !/\/catalogue\/\d+-[a-z0-9]+/i.test(link.pathname) && !/\.pdf$/i.test(link.pathname)) continue;
    const title=clean(match[2]);
    const id=forcedStore??storeId(title);
    const [from,to]=periodFromTitle(title);
    const item=entry(id,title||`Catalogue ${id}`,link.href,from,to,url);
    if(item) result.push(item);
  }
  return [...new Map(result.map(x=>[x.id,x])).values()];
}

// ───────────── OFFRES PRODUIT (pages Bonial des enseignes) ─────────────
const toPrice=v=>{
  if(v==null) return null;
  if(typeof v==='number') return v>0&&v<10000?Math.round(v*100)/100:null;
  if(typeof v==='string'){const m=v.replace(/\s/g,'').match(/(\d+)[.,](\d{1,2})|^(\d+)€?$/);if(!m)return null;const n=m[3]?Number(m[3]):Number(m[1]+'.'+m[2].padEnd(2,'0'));return n>0&&n<10000?n:null;}
  if(typeof v==='object') return toPrice(v.value??v.amount??v.price??v.current??v.min);
  return null;
};
const httpsImage=v=>{
  const raw=typeof v==='string'?v:v&&typeof v==='object'?(v.url??v.src??v.large??v.medium??v.small):null;
  if(!raw||typeof raw!=='string') return null;
  try{const u=new URL(raw.startsWith('//')?'https:'+raw:raw);return u.protocol==='https:'?u.href:null;}catch{return null;}
};
/**
 * Promo réservée à la carte / l'appli du magasin ? Renvoie la phrase concernée (courte), sinon null.
 * Ex. Bonial : "Offre réservée aux porteurs de Carte fidélité".
 */
export function loyaltyCondition(text){
  const t=String(text??'');
  if(!t) return null;
  const re=/(lidl\s*plus|carte\s+(de\s+)?fid[ée]lit[ée]|porteurs?\s+de\s+(la\s+)?carte|avec\s+(la|votre|ma)\s+carte|carte\s+(club|carrefour|auchan|monoprix|intermarch[ée]|leclerc|picard)|club\s+carrefour|ma\s+carte\s+auchan|monop'?\s*fid|programme\s+de\s+fid[ée]lit[ée]|cr[ée]dit[ée]s?\s+sur\s+(la|votre)\s+(carte|cagnotte)|cagnott|avec\s+l'?\s*appli|via\s+l'?\s*appli|coupon\s+(à|a)\s+activer|bon\s+de\s+r[ée]duction)/i;
  const sentence=t.split(/[\n\r]+|(?<=[.!])\s+/).map(x=>clean(x)).find(x=>re.test(x));
  return sentence?sentence.slice(0,120):null;
}

function offerEntry(store,{name,brand,price,oldPrice,unitPrice,deal,image,validFrom,validUntil,loyalty},source){
  name=clean(name).slice(0,160);
  deal=clean(deal).replace(/^-$/,'').slice(0,80)||null;
  if(!store||!name||(price==null&&!deal)) return null;          // ni prix ni offre : rien à montrer
  const original=price!=null&&oldPrice!=null&&oldPrice>price?oldPrice:null;
  return {
    id:createHash('sha256').update([store,clean(brand).toLowerCase(),name.toLowerCase(),price??deal].join('|')).digest('hex').slice(0,32),
    storeId:store,name,brand:clean(brand).slice(0,80)||null,
    price,originalPrice:original,unitPrice:clean(unitPrice).slice(0,40)||null,deal,
    imageUrl:httpsImage(image),validFrom:date(validFrom),validUntil:date(validUntil),source,
    loyalty:loyaltyCondition([loyalty,deal].filter(Boolean).join('\n'))
  };
}

/** Format réel des pages Bonial : pageInformation.offers.{main,otherPublishers,topRanked}.items */
function bonialOffers(data,url,forcedStore){
  const groups=data?.props?.pageProps?.pageInformation?.offers;
  if(!groups||typeof groups!=='object') return [];
  const out=[];
  for(const group of Object.values(groups)) {
    for(const o of (Array.isArray(group?.items)?group.items:[])) {
      if(o?.type!=='OFFER') continue;
      const p=o.prices??{};
      const item=offerEntry(storeId(o.publisherName??'')??forcedStore,{
        name:o.title,brand:o.brand,
        price:toPrice(p.mainPrice),oldPrice:toPrice(p.secondaryPrice),
        unitPrice:p.priceByBaseUnit,deal:p.description,
        image:o.offerImages?.url?.large??o.offerImages?.url?.normal,
        validFrom:o.validFrom,validUntil:o.validUntil,
        loyalty:[o.description,p.conditions,o.conditions].filter(x=>typeof x==='string').join('\n')
      },url);
      if(item) out.push(item);
    }
  }
  return out;
}

/** Offres produit d'une page : objets JSON qui ont un nom ET un prix, puis texte alt "Promo X à 8,99 € dans le catalogue Y". */
export function parseOffers(html,url,forcedStore=null) {
  const out=[];
  for(const match of html.matchAll(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data=JSON.parse(match[1]); } catch { continue; }
    const known=bonialOffers(data,url,forcedStore);
    if(known.length) { out.push(...known); continue; }   // format connu : pas de recherche générique
    let visited=0;
    (function walk(o,depth=0){
      if(!o||typeof o!=='object'||depth>25||++visited>40000) return;
      if(!Array.isArray(o) && o.type!=='BROCHURE') {
        const name=o.productName??o.name??o.title??o.product?.name;
        const price=toPrice(o.price??o.prices?.price??o.priceData?.price??o.deal?.price??o.salesPrice??o.currentPrice);
        if(typeof name==='string' && price!=null) {
          const store=storeId(o.publisher?.name??o.publisherName??o.retailerName??o.retailer?.name??'')??forcedStore;
          const item=offerEntry(store,{
            name,brand:o.brand?.name??o.brandName??o.brand,price,
            oldPrice:toPrice(o.oldPrice??o.originalPrice??o.regularPrice??o.referencePrice??o.priceBefore??o.strikePrice??o.prices?.oldPrice??o.priceData?.oldPrice??o.deal?.oldPrice),
            unitPrice:o.unitPrice??o.basePrice??o.prices?.unitPrice,
            image:o.image??o.imageUrl??o.images?.[0]??o.product?.image,
            validFrom:o.validFrom??o.startDate,validUntil:o.validUntil??o.validTo??o.endDate,
            loyalty:typeof o.description==='string'?o.description:null
          },url);
          if(item) out.push(item);
        }
      }
      for(const child of Object.values(o)) walk(child,depth+1);
    })(data);
  }
  if(!out.length) {
    for(const m of html.matchAll(/<img\b[^>]*>/gi)) {
      const tag=m[0];
      const alt=clean((tag.match(/\balt\s*=\s*"([^"]*)"/i)??[])[1]);
      const a=alt.match(/^Promo\s+(.+?)\s+à\s+([\d\s.,]+)\s*€\s+dans le catalogue\s+(.+)$/i);
      if(!a) continue;
      const src=(tag.match(/\b(?:data-src|src)\s*=\s*"([^"]+)"/i)??[])[1];
      const item=offerEntry(storeId(a[3])??forcedStore,{name:a[1],price:toPrice(a[2]),image:src},url);
      if(item) out.push(item);
    }
  }
  return [...new Map(out.map(x=>[x.id,x])).values()];
}

export function mergeFeed(results,previous=[],now=new Date()) {
  const today=now.toISOString().slice(0,10);
  const catalogues=[];
  const status=[];
  for(const store of stores) {
    const candidates=results.flatMap(r=>r.items??[]).filter(x=>x.storeId===store.id&&allowed(x.url)&&(!x.validUntil||x.validUntil>=today)&&(!x.validFrom||x.validFrom<=today));
    const fresh=[...new Map(candidates.map(x=>[[x.storeId,x.title.toLowerCase(),x.validFrom,x.validUntil].join('|'),x])).values()];
    const old=previous.filter(x=>x.storeId===store.id&&!String(x.id).startsWith('demo')&&allowed(x.url)&&x.fetchedAt&&Date.parse(x.fetchedAt)>=now.getTime()-14*86400000&&(!x.validUntil||x.validUntil>=today));
    const selected=fresh.length?fresh.map(x=>({...x,fetchedAt:now.toISOString(),stale:false})):old.map(x=>({...x,stale:true}));
    catalogues.push(...selected);
    status.push({storeId:store.id,name:store.name,officialUrl:store.url,status:fresh.length?'ok':selected.length?'stale':'unavailable',message:fresh.length?'Catalogues récupérés':results.find(r=>r.storeId===store.id)?.error??(selected.length?'Dernière récupération conservée':'Aucun catalogue extrait')});
  }
  const offers=[];
  for(const store of stores) {
    const list=results.flatMap(r=>r.offers??[]).filter(x=>x.storeId===store.id&&(!x.validUntil||x.validUntil>=today));
    offers.push(...[...new Map(list.map(x=>[x.id,x])).values()].slice(0,60).map(x=>({...x,fetchedAt:now.toISOString()})));
  }
  return {schemaVersion:2,generatedAt:now.toISOString(),offers,locationLabel:`${process.env.CITY??'Paris'} ${process.env.POSTAL_CODE??'75003'}`,catalogues,stores:status};
}

async function fetchDocument(url,storeId=null) {
  try {
    const response=await fetch(url,{headers:{'User-Agent':'CourseoCatalogues/0.2 (+https://github.com/colinos10/courseo-catalogues)','Accept':'text/html','Accept-Language':'fr-FR'},signal:AbortSignal.timeout(15000),redirect:'follow'});
    if(!response.ok) return {storeId,items:[],error:`Source indisponible (HTTP ${response.status})`};
    if(!allowed(response.url)) return {storeId,items:[],error:'Redirection vers une source non autorisée'};
    let bytes=0;const chunks=[];
    for await(const chunk of response.body) { bytes+=chunk.byteLength;if(bytes>3_000_000) throw new Error('Page trop volumineuse');chunks.push(chunk); }
    const html=Buffer.concat(chunks).toString('utf8');
    const offers=new URL(response.url).hostname.endsWith('bonial.fr')?parseOffers(html,response.url,storeId):[];
    if(process.env.DEBUG_DUMP && storeId==='carrefour' && response.url.includes('bonial.fr/Enseignes')) {
      const { mkdir } = await import('node:fs/promises');
      await mkdir('debug',{recursive:true});
      await writeFile('debug/bonial-carrefour.html',html);
    }
    return {storeId,items:parseDocument(html,response.url,storeId),offers};
  } catch { return {storeId,items:[],error:'Source indisponible ou délai dépassé'}; }
}
export async function main() {
  const output=process.env.OUTPUT??'catalogues.json';
  let previous=[];try { const old=JSON.parse(await readFile(output,'utf8'));previous=Array.isArray(old)?old:old.catalogues??[]; } catch { /* First run */ }
  const shelf=new URL('https://www.bonial.fr/shelf');
  for(const [k,v] of Object.entries({lat:process.env.LATITUDE??'48.8558',lng:process.env.LONGITUDE??'2.3494',zip:process.env.POSTAL_CODE??'75003',city:process.env.CITY??'Paris'})) shelf.searchParams.set(k,v);
  const slugs={carrefour:'Carrefour',leclerc:'E-Leclerc',intermarche:'Intermarche',auchan:'Auchan',lidl:'Lidl',aldi:'Aldi',superu:'Super-U',monoprix:'Monoprix',franprix:'Franprix',grandfrais:'Grand-Frais'};
  const sources=[{url:shelf.href,id:null},...stores,...Object.entries(slugs).map(([id,slug])=>({id,url:'https://www.bonial.fr/Enseignes/'+slug}))];
  const results=[];
  // At most three public pages at once. Never retry a denied request or bypass a block.
  for(let i=0;i<sources.length;i+=3) results.push(...await Promise.all(sources.slice(i,i+3).map(s=>fetchDocument(s.url,s.id))));
  const feed=mergeFeed(results,previous);
  const save=async()=>{const temporary=output+'.tmp';await writeFile(temporary,JSON.stringify(feed,null,2)+'\n');await rename(temporary,output);};

  // 1) Infos Open Food Facts déjà connues (cache) : appliquées sans aucune requête, puis on enregistre tout de suite.
  //    Ainsi, même si la suite est interrompue, les catalogues et promos du jour sont sauvegardés.
  let enrich=null,cache=null,cachePath=null,saveCache=null;
  if(process.env.OFF!=='0' && feed.offers.length) {
    const mod=await import('./off.mjs');
    enrich=mod.enrichOffers;saveCache=mod.saveCache;
    cachePath=process.env.OFF_CACHE??'off-cache.json';
    cache=await mod.loadCache(cachePath);
    await enrich(feed.offers,cache,{get:async()=>null,budget:0});
  }
  await save();
  console.log(`Catalogues enregistrés : ${feed.catalogues.length} catalogues, ${feed.offers.length} promos.`);

  // 2) Magasins autour du point (OpenStreetMap), une fois par semaine au plus
  const {updateStores}=await import('./stores.mjs');
  const magasins=await updateStores({lat:Number(process.env.LATITUDE??'48.8558'),lng:Number(process.env.LONGITUDE??'2.3494'),radius:Number(process.env.STORES_RADIUS??2500),label:[process.env.CITY??'Paris',process.env.POSTAL_CODE??'75003'].join(' ')});
  console.log('Magasins :',JSON.stringify(magasins));

  // 3) Nouvelles recherches Open Food Facts : 10 minutes maximum, sauvegarde tous les 10 produits
  let off=null;
  if(enrich) {
    const {politeClient}=await import('./off.mjs');
    const minutes=Number(process.env.OFF_MINUTES??10);
    const progress=async()=>{await save();await saveCache(cachePath,cache);};
    off=await enrich(feed.offers,cache,{get:politeClient(),budget:Number(process.env.OFF_BUDGET??80),
      deadline:Date.now()+minutes*60_000,log:line=>console.log(line),onProgress:progress});
    await progress();
  }
  console.log(JSON.stringify({magasins,catalogues:feed.catalogues.length,offers:feed.offers.length,openFoodFacts:off,withNutriScore:feed.offers.filter(o=>o.off?.nutriScore).length,offersPerStore:Object.fromEntries(stores.map(s=>[s.id,feed.offers.filter(o=>o.storeId===s.id).length])),stores:feed.stores.map(s=>({store:s.storeId,status:s.status,message:s.message}))},null,2));
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await main();
