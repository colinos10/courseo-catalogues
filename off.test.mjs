import test from 'node:test';
import assert from 'node:assert/strict';
import {bestMatch,summarize,enrichOffers,tokens,cacheKey,politeClient} from './off.mjs';

const carteNoire={code:'3016570001030',product_name:'Café en grains Espresso Brésil',brands:'Carte Noire',nutriscore_grade:'unknown',ecoscore_grade:'c',nova_group:1,nutriments:{'energy-kcal_100g':2}};
const meo={code:'3165950210151',product_name:'Espresso Café en grains',brands:'Méo',nutriscore_grade:'a'};
const lactel={code:'3252210390014',product_name_fr:'Lait UHT demi-écrémé',brands:'Lactel',nutriscore_grade:'b',nova_group:1,nutriments:{'energy-kcal_100g':46,'sugars_100g':4.8,'fat_100g':1.6}};

test('the brand must match: Carte Noire never becomes Méo',()=>{
  assert.equal(bestMatch({brand:'CARTE NOIRE',name:'Café en grains'},[meo,carteNoire]).code,'3016570001030');
  assert.equal(bestMatch({brand:'CARTE NOIRE',name:'Café en grains'},[meo]),null);
});
test('names are compared word by word, ignoring dots, accents and filler words',()=>{
  assert.deepEqual([...tokens('Lait U.H.T. "Format XXL"')],['lait','uht']);
  assert.equal(bestMatch({brand:'LACTEL',name:'Lait U.H.T. "Format XXL"'},[lactel]).code,'3252210390014');
});
test('only valid grades and numbers are kept',()=>{
  const s=summarize(carteNoire);
  assert.equal(s.nutriScore,null);assert.equal(s.ecoScore,'c');assert.equal(s.novaGroup,1);assert.equal(s.energyKcal,2);
  assert.equal(summarize(lactel).nutriScore,'b');
});

function fakeGet(map){const calls=[];const get=async url=>{calls.push(url);for(const [k,v] of Object.entries(map)) if(url.includes(k)) return v;return {products:[]};};get.calls=calls;return get;}

test('one search per brand, shared by all its offers, and results are cached',async()=>{
  const offers=[{brand:'LACTEL',name:'Lait U.H.T. "Format XXL"'},{brand:'LACTEL',name:'Lait demi-écrémé UHT'},{brand:'CARTE NOIRE',name:'Café en grains'}];
  const get=fakeGet({'brands_tags=lactel':{products:[lactel]},'brands_tags=carte-noire':{products:[carteNoire]}});
  const cache={};
  const stats=await enrichOffers(offers,cache,{get,now:1000});
  assert.equal(offers[0].off.nutriScore,'b');assert.equal(offers[1].off.code,'3252210390014');assert.equal(offers[2].off.code,'3016570001030');
  assert.equal(get.calls.filter(u=>u.includes('brands_tags')).length,2);
  assert.equal(stats.found,3);
  // nuit suivante : aucune requête, tout vient du cache
  const again=[{brand:'LACTEL',name:'Lait U.H.T. "Format XXL"'}];
  const get2=fakeGet({});
  await enrichOffers(again,cache,{get:get2,now:2000});
  assert.equal(get2.calls.length,0);assert.equal(again[0].off.nutriScore,'b');
});
test('vague names without brand are skipped; a silent service is retried another night',async()=>{
  const cache={};
  const vague=[{brand:null,name:'Café en grains'}];
  const g=fakeGet({});
  assert.equal((await enrichOffers(vague,cache,{get:g})).skipped,1);assert.equal(g.calls.length,0);
  const down=async()=>null;
  const o=[{brand:'LACTEL',name:'Lait UHT'}];
  const st=await enrichOffers(o,cache,{get:down});
  assert.equal(st.postponed,1);assert.equal(cache[cacheKey(o[0])],undefined);
});
test('not found is remembered for a week, found for a month',async()=>{
  const cache={};const day=86400000;
  await enrichOffers([{brand:'INCONNU',name:'Produit mystère rare'}],cache,{get:fakeGet({}),now:0});
  const g=fakeGet({});
  await enrichOffers([{brand:'INCONNU',name:'Produit mystère rare'}],cache,{get:g,now:6*day});
  assert.equal(g.calls.length,0);
  await enrichOffers([{brand:'INCONNU',name:'Produit mystère rare'}],cache,{get:g,now:8*day});
  assert.ok(g.calls.length>0);
});
test('the polite client waits, retries after 429 and identifies itself',async()=>{
  const waits=[];let n=0;const seen=[];
  const fetchImpl=async(url,opt)=>{seen.push(opt.headers['user-agent']);n++;return n===1?{status:429,ok:false}:{status:200,ok:true,json:async()=>({products:[1]})};};
  const get=politeClient(fetchImpl,{gapMs:6500,wait:async ms=>{waits.push(ms);}});
  assert.deepEqual(await get('https://x'),{products:[1]});
  assert.equal(n,2);assert.ok(waits.includes(30000));assert.match(seen[0],/CourseoCatalogBot/);
});
