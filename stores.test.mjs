import test from 'node:test';
import assert from 'node:assert/strict';
import {osmStoreId,parseOverpass,updateStores,overpassQuery} from './stores.mjs';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';

test('OpenStreetMap brands map to the app store ids',()=>{
  assert.equal(osmStoreId({brand:'Carrefour City',name:'Carrefour City Rambuteau'}),'carrefour');
  assert.equal(osmStoreId({brand:"Monop'"}),'monoprix');
  assert.equal(osmStoreId({brand:'U Express'}),'superu');
  assert.equal(osmStoreId({name:'My Auchan'}),'auchan');
  assert.equal(osmStoreId({brand:'Franprix'}),'franprix');
  assert.equal(osmStoreId({brand:'G20',name:'G20 Rambuteau'}),'g20');
  assert.equal(osmStoreId({name:'Supermarchés G20'}),'g20');
  assert.equal(osmStoreId({brand:'Picard',name:'Picard',shop:'frozen_food'}),'picard');
  assert.equal(osmStoreId({name:'Épicerie du coin'}),null);
});
test('nodes and buildings (ways) are both read, unknown brands dropped',()=>{
  const stores=parseOverpass({elements:[
    {type:'node',id:1,lat:48.86,lon:2.35,tags:{shop:'supermarket',brand:'Franprix',name:'Franprix','addr:housenumber':'12','addr:street':'Rue de Bretagne','addr:postcode':'75003','addr:city':'Paris',opening_hours:'Mo-Sa 08:00-21:00; Su 09:00-13:00'}},
    {type:'way',id:2,center:{lat:48.861,lon:2.356},tags:{shop:'supermarket',brand:'Carrefour Market'}},
    {type:'node',id:3,lat:48.8,lon:2.3,tags:{shop:'convenience',name:'Épicerie'}}
  ]});
  assert.equal(stores.length,2);
  assert.deepEqual(stores.map(s=>s.storeId),['carrefour','franprix']);
  assert.equal(stores[1].address,'12 Rue de Bretagne, 75003 Paris');
  assert.equal(stores[1].openingHours,'Mo-Sa 08:00-21:00; Su 09:00-13:00');
  assert.equal(stores[0].id,'way/2');assert.equal(stores[0].lat,48.861);
  assert.match(overpassQuery(48.85,2.35,2500),/around:2500,48.85,2.35/);
  assert.match(overpassQuery(48.85,2.35,2500),/frozen_food/);
});
test('the store list is refreshed at most once a week, and never replaced by an empty answer',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'stores-'));const path=join(dir,'magasins.json');
  let calls=0;
  const ok=async()=>{calls++;return {ok:true,json:async()=>({elements:[{type:'node',id:1,lat:48.86,lon:2.35,tags:{brand:'Lidl'}}]})};};
  const now=new Date('2026-12-04T05:00:00Z');
  assert.equal((await updateStores({path,fetchImpl:ok,now})).count,1);
  assert.equal((await updateStores({path,fetchImpl:ok,now:new Date('2026-12-08T05:00:00Z')})).updated,false);
  assert.equal(calls,1);
  const empty=async()=>({ok:true,json:async()=>({elements:[]})});
  const r=await updateStores({path,fetchImpl:empty,now:new Date('2026-12-20T05:00:00Z')});
  assert.equal(r.updated,false);assert.equal(JSON.parse(await readFile(path,'utf8')).stores.length,1);
  const down=async()=>({ok:false,status:504});
  assert.match((await updateStores({path,fetchImpl:down,now:new Date('2026-12-30T05:00:00Z')})).reason,/504/);
  // le premier serveur est saturé, le deuxième répond : la liste est mise à jour
  let tried=[];
  const second=async(url)=>{tried.push(url);return tried.length===1?{ok:false,status:429}:{ok:true,json:async()=>({elements:[{type:'node',id:9,lat:48.86,lon:2.35,tags:{brand:'Monoprix'}}]})};};
  const r2=await updateStores({path,fetchImpl:second,now:new Date('2027-01-10T05:00:00Z')});
  assert.equal(r2.updated,true);assert.equal(tried.length,2);
});
