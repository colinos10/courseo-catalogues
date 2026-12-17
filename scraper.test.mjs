import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseDocument,mergeFeed,allowed,storeId,periodFromTitle,parseOffers} from './scraper.mjs';
import {stores} from './common.mjs';
test('recognises brands including accents',()=>{
  assert.equal(storeId('Intermarché'), 'intermarche');assert.equal(storeId('E.Leclerc'),'leclerc');assert.equal(storeId('Magasins U'),'superu');assert.equal(storeId('Inconnu'),null);
});
test('accepts only trusted HTTPS catalogue URLs',()=>{
  assert.equal(allowed('https://www.carrefour.fr/a.pdf'),true);assert.equal(allowed('http://www.carrefour.fr/a.pdf'),false);assert.equal(allowed('https://carrefour.fr.attacker.test/a'),false);assert.equal(allowed('javascript:alert(1)'),false);
});
test('parses observed Next JSON without inventing prices',()=>{
  const html='<script id="__NEXT_DATA__">'+JSON.stringify({props:{pageProps:{brochures:[{publisherName:'Carrefour',publishedUrl:'https://www.bonial.fr/brochures/123456',validUntil:'2026-11-05T20:00:00Z'}]}}})+'</script>';
  const result=parseDocument(html,'https://www.bonial.fr/shelf');
  assert.equal(result.length,1);assert.equal(result[0].storeId,'carrefour');assert.equal(result[0].validUntil,'2026-11-05');assert.equal('products' in result[0],false);
});
test('keeps direct PDFs and ignores generic catalogue links',()=>{
  const result=parseDocument('<a href="/catalogues">Catalogues</a><a href="/offres.pdf">Nos offres</a>','https://www.carrefour.fr/catalogues','carrefour');
  assert.equal(result.length,1);assert.equal(result[0].url,'https://www.carrefour.fr/offres.pdf');assert.equal(result[0].validUntil,null);
});
test('errors never generate demonstration prices or resurrect expired brochures',()=>{
  const now=new Date('2026-10-29T12:00:00Z');
  const old=[{id:'demo_carrefour',storeId:'carrefour',url:'https://www.carrefour.fr/catalogues'},{id:'old',storeId:'lidl',url:'https://www.lidl.fr/a.pdf',validUntil:'2026-10-28',fetchedAt:now.toISOString()}];
  const feed=mergeFeed([],old,now);assert.equal(feed.catalogues.length,0);assert.equal(feed.stores.length,stores.length);assert.equal(feed.offers.length,0);assert.equal(feed.stores.every(s=>s.status==='unavailable'),true);
});
test('retains recent last known links while marking them stale',()=>{
  const old=[{id:'old',storeId:'lidl',url:'https://www.lidl.fr/a.pdf',validUntil:'2026-11-02',fetchedAt:'2026-10-28T12:00:00Z'}];
  const feed=mergeFeed([],old,new Date('2026-10-29T12:00:00Z'));assert.equal(feed.catalogues[0].stale,true);
});
test('parses the current Lidl leaflet link structure',()=>{
  const result=parseDocument('<a class="flyer" href="https://www.lidl.fr/l/catalogue-de-la-semaine/du-29-10-au-04-11-les-promos-de-la-semaine/ar/0?lf=HHZ">Du 29/10 au 04/11 Les promos de la semaine</a>','https://www.lidl.fr/c/catalogues-en-ligne/s10017753','lidl');
  assert.equal(result.length,1);assert.equal(result[0].storeId,'lidl');assert.match(result[0].validUntil,/^\d{4}-11-04$/);
});
test('Auchan categories are excluded and explicit dates are extracted',()=>{
 const result=parseDocument('<a href="/catalogue/hypermarche">Hypermarch&#xE9;s</a><a href="/catalogue/4025-Ml0oKsnG">Parapharmacie, beaut&#xE9; Du 27/10 au 29/11/2026</a>','https://www.auchan.fr/catalogue/','auchan');
 assert.equal(result.length,1);assert.match(result[0].title,/beauté/);assert.equal(result[0].validFrom,'2026-10-27');assert.equal(result[0].validUntil,'2026-11-29');
});
test('Bonial publisher brochures retain identity and use French local dates',()=>{
 const html='<script id="__NEXT_DATA__">'+JSON.stringify({props:{pageProps:{pageInformation:{brochures:{publisher:[{type:'BROCHURE',contentId:'abc',title:'Carrefour semaine',publisher:{name:'Carrefour'},validFrom:'2026-10-26T23:00:00.000+0000',validUntil:'2026-11-09T22:55:00.000+0000'}]}}}}})+'</script>';
 const result=parseDocument(html,'https://www.bonial.fr/Enseignes/Carrefour','carrefour');
 assert.equal(result.length,1);assert.equal(result[0].validFrom,'2026-10-27');assert.equal(result[0].linkType,'sourcePage');assert.equal(result[0].url,'https://www.bonial.fr/Enseignes/Carrefour');
});
test('reads Lidl dates without a year, across the new year',()=>{
  const dec=new Date('2026-12-04T12:00:00Z');
  assert.deepEqual(periodFromTitle('Du 03/12 au 09/12 Les promos',dec),['2026-12-03','2026-12-09']);
  assert.deepEqual(periodFromTitle('Du 29/12 au 04/01 Les promos',dec),['2026-12-29','2027-01-04']);
  assert.deepEqual(periodFromTitle('Sans date',dec),[null,null]);
});
test('identical brochures are listed once',()=>{
  const now=new Date('2026-12-04T12:00:00Z');
  const item=(id)=>({id,storeId:'carrefour',title:'Prêt pour un Noël magique ?',url:'https://www.bonial.fr/Enseignes/Carrefour',validFrom:'2026-12-01',validUntil:'2026-12-24'});
  const feed=mergeFeed([{items:[item('a'),item('b'),item('c')]}],[],now);
  assert.equal(feed.catalogues.length,1);
});
test('reads product offers from Bonial JSON, never brochures',()=>{
  const html='<script id="__NEXT_DATA__">'+JSON.stringify({props:{pageProps:{offers:[
    {name:'Bloc de Foie Gras de Canard',brand:{name:'DELPEYRAT'},price:{value:17.48},oldPrice:26.49,image:{url:'https://cdn.example.net/a.jpg'},publisher:{name:'Carrefour'},validUntil:'2026-12-14T22:00:00Z'},
    {type:'BROCHURE',title:'Catalogue',price:3}
  ]}}})+'</script>';
  const offers=parseOffers(html,'https://www.bonial.fr/Enseignes/Carrefour','carrefour');
  assert.equal(offers.length,1);
  assert.equal(offers[0].storeId,'carrefour');assert.equal(offers[0].price,17.48);assert.equal(offers[0].originalPrice,26.49);
  assert.equal(offers[0].brand,'DELPEYRAT');assert.equal(offers[0].imageUrl,'https://cdn.example.net/a.jpg');assert.equal(offers[0].validUntil,'2026-12-14');
});
test('falls back to image alt text "Promo X à 8,99 € dans le catalogue Y"',()=>{
  const html='<img src="https://cdn.example.net/boots.jpg" alt="Promo Boots femme à 8,99 € dans le catalogue Carrefour">';
  const offers=parseOffers(html,'https://www.bonial.fr/Enseignes/Carrefour','carrefour');
  assert.equal(offers.length,1);assert.equal(offers[0].name,'Boots femme');assert.equal(offers[0].price,8.99);assert.equal(offers[0].originalPrice,null);
});
test('expired offers are dropped and the feed keeps them per store',()=>{
  const now=new Date('2026-12-04T12:00:00Z');
  const o=(id,until)=>({id,storeId:'lidl',name:'X'+id,price:1,validUntil:until});
  const feed=mergeFeed([{items:[],offers:[o('a','2026-12-03'),o('b','2026-12-10'),o('c',null)]}],[],now);
  assert.deepEqual(feed.offers.map(x=>x.id),['b','c']);
});
test('reads the real Bonial offer format: brand, old price, unit price, deal, dates',()=>{
  const offer=(title,brand,main,second,extra={})=>({type:'OFFER',publisherName:'Carrefour',title,brand,
    offerImages:{url:{large:'https://content-media.bonial.biz/x/y.jpeg?impolicy=SEO-OFFER'}},
    validFrom:'2026-12-07T23:00:00.000+0000',validUntil:'2026-12-21T22:55:00.000+0000',
    prices:{mainPrice:main,secondaryPrice:second,priceByBaseUnit:'',description:'-',...extra}});
  const html='<script id="__NEXT_DATA__">'+JSON.stringify({props:{pageProps:{pageInformation:{offers:{main:{items:[
    offer('Café en grains','CARTE NOIRE',13.17,19.95,{description:'Promo : 34%'}),
    offer('Lait U.H.T. "Format XXL"','LACTEL',11.89,0,{priceByBaseUnit:'0.99€ / L'}),
    offer('SUR TOUS LES FILTRES À CAFÉ','MELITTA',0,0,{description:'Le 2ème à -50%'}),
    offer('Rien','X',0,0)
  ]},topRanked:{items:[]}}}}}})+'</script>';
  const o=parseOffers(html,'https://www.bonial.fr/Enseignes/Carrefour','carrefour');
  assert.equal(o.length,3);
  assert.equal(o[0].brand,'CARTE NOIRE');assert.equal(o[0].price,13.17);assert.equal(o[0].originalPrice,19.95);assert.equal(o[0].deal,'Promo : 34%');
  assert.equal(o[0].validFrom,'2026-12-08');assert.equal(o[0].validUntil,'2026-12-21');
  assert.equal(o[1].originalPrice,null);assert.equal(o[1].unitPrice,'0.99€ / L');assert.equal(o[1].deal,null);
  assert.equal(o[2].price,null);assert.equal(o[2].deal,'Le 2ème à -50%');
});

test('détecte les promos réservées à la carte ou à l\'appli', async () => {
  const { loyaltyCondition } = await import('./scraper.mjs');
  assert.equal(
    loyaltyCondition("Brut, Blanc, 75 cl.\nOffre réservée aux porteurs de Carte fidélité\rLa bouteille"),
    'Offre réservée aux porteurs de Carte fidélité'
  );
  assert.equal(loyaltyCondition('Avec Lidl Plus : -30% sur le café'), 'Avec Lidl Plus : -30% sur le café');
  assert.equal(loyaltyCondition('Soit 2,50 € crédités sur votre carte'), 'Soit 2,50 € crédités sur votre carte');
  assert.equal(loyaltyCondition('Brut, Blanc, 75 cl.'), null);
  assert.equal(loyaltyCondition(null), null);
});
test('new store brands are recognised',()=>{
  assert.equal(storeId('Netto'),'netto');
  assert.equal(storeId('Casino Supermarché'),'casino');
  assert.equal(storeId('Leader Price'),'leaderprice');
  assert.equal(storeId('Naturalia'),'naturalia');
  assert.equal(storeId('La Vie Claire'),'lavieclaire');
  assert.equal(storeId('Grand Frais'),'grandfrais');
});
