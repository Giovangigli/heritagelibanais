import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchPublishedContent, parsePublishedPosts} from './mailing-content.mjs';
import {nextParisMorning} from './mailing-api.mjs';
import {renderEventEmail, renderWelcomeTemplate} from './brevo-email.mjs';

test('published catalogue separates stories from future dated events',()=>{
  const posts=[
    {id:1,date:'2026-11-02T12:00:00',link:'https://heritage-libanais.fr/recit/',title:{rendered:'Le cèdre &amp; le Liban'},content:{rendered:'<section class="editorial-carousel"><img class="new-cover-mark" src="https://heritage-libanais.fr/logo.png"><div class="new-slide-copy"><p>Un premier paragraphe vérifié et relu.</p></div><img src="https://heritage-libanais.fr/cedre.jpg" alt="Un cèdre &amp; la montagne"></section>'}},
    {id:2,date:'2026-11-03T12:00:00',link:'https://heritage-libanais.fr/ancien/',title:{rendered:'Ancien événement'},content:{rendered:'<section class="event-hero"><time datetime="2026-06-04T18:30:00+02:00">4 juin</time></section>'}},
    {id:3,date:'2026-11-04T12:00:00',link:'https://heritage-libanais.fr/futur/',title:{rendered:'Prochaine rencontre'},content:{rendered:'<article class="studio-event-page studio-event-icon-04-navire-phenicien"><section class="event-hero"><time datetime="2026-12-04T18:30:00+01:00">4 décembre</time><div class="event-story-copy"><p>Une rencontre à venir.</p></div></section></article>'}},
  ];
  const result=parsePublishedPosts(posts,Date.parse('2026-11-05T12:00:00Z'));
  assert.deepEqual(result.map(x=>x.id),[3,1]);
  assert.equal(result[1].title,'Le cèdre & le Liban');
  assert.equal(result[1].intro,'Un premier paragraphe vérifié et relu.');
  assert.equal(result[1].imageUrl,'https://heritage-libanais.fr/cedre.jpg');
  assert.equal(result[1].imageAlt,'Un cèdre & la montagne');
  assert.match(result[0].date,/4 décembre 2026/);
  assert.equal(result[0].pictogram,'04-navire-phenicien');
});

test('email uses the event pictogram, readable details and a footer suited to its audience', () => {
  const input = {
    title: 'Les routes maritimes de la Phénicie',
    intro: 'Une rencontre pour découvrir le patrimoine maritime libanais.',
    date: '12 février 2027 à 18 h',
    venue: 'Paris',
    url: 'https://heritage-libanais.fr/evenement/',
    pictogram: '04-navire-phenicien',
    imageUrl: 'https://heritage-libanais.fr/visuel.jpg',
  };
  const campaign = renderEventEmail({...input, purpose: 'invitation'}).html;
  assert.match(campaign, /\/signature-vert\.png" alt="Héritage Libanais"/);
  assert.match(campaign, /\/04-navire-phenicien\.png" alt="" width="56" height="56"/);
  assert.match(campaign, /Paris[\s\S]*Voir l’évènement[\s\S]*visuel\.jpg/);
  assert.match(campaign, /href="{{ unsubscribe }}"/);
  assert.match(campaign, /&#x2197;&#xFE0E;/);
  const reminder = renderEventEmail({...input, purpose: 'reminder', pictogram: '../image'}).html;
  assert.match(reminder, /\/03-cedre\.png"/);
  assert.doesNotMatch(reminder, /{{ unsubscribe }}/);
});

test('welcome keeps the parameters supplied by the WordPress newsletter plugin', () => {
  const {html} = renderWelcomeTemplate();
  assert.match(html, /{% if params\.STORY_IMAGE_URL %}[\s\S]*?{{ params\.STORY_IMAGE_ALT }}/);
  assert.match(html, /{% if params\.EVENT_URL %}[\s\S]*?{{ params\.EVENT_DATE }}/);
  assert.match(html, /href="{{ params\.STORY_URL }}"/);
  assert.match(html, /href="{{ unsubscribe }}"/);
});

test('two Paris mornings stay at 10:00 when daylight saving time changes',()=>{
  assert.equal(nextParisMorning(1,new Date('2026-03-28T12:00:00Z')),'2026-03-29T08:00:00.000Z');
  assert.equal(nextParisMorning(2,new Date('2026-03-28T12:00:00Z')),'2026-03-30T08:00:00.000Z');
  assert.equal(nextParisMorning(1,new Date('2026-10-24T12:00:00Z')),'2026-10-25T09:00:00.000Z');
});

test('Mailing reads the fresh WordPress catalog and retains native registration and venue', async () => {
  const post = {
    id: 209,
    date: '2098-12-16T22:00:00',
    link: 'https://heritage-libanais.fr/evenement-de-recette/',
    title: {rendered: 'Rencontre de recette'},
    content: {rendered: `<article class="studio-event-page studio-wordpress-registration">
      <header class="event-hero"><p><time datetime="2099-01-23T18:00:00+01:00">23 janvier</time></p>
      <p>Lieu fictif</p></header><dl><div><dt>Lieu</dt><dd>Lieu fictif</dd></div></dl></article>`},
  };
  let freshPosts = [];
  const fetchCatalog = async (_url, options) => {
    assert.equal(options.cache, 'no-store');
    return catalogFixture(freshPosts);
  };
  assert.deepEqual(await fetchPublishedContent(fetchCatalog), []);
  freshPosts = [post];
  const [event] = await fetchPublishedContent(fetchCatalog);
  assert.equal(event.id, post.id);
  assert.equal(event.venue, 'Lieu fictif');
  assert.equal(event.registrationSource, 'wordpress');
  assert.equal(event.registrationUrl, post.link + '#inscription');
});


function catalogFixture(posts) {
  const items = parsePublishedPosts(posts, Date.now(), {includePastEvents:true})
    .map(item => ({...item,wordpressId:item.id}));
  return Response.json({version:1,items,nextBeforeId:null});
}

test('the public catalog follows cursors beyond one hundred records and preserves historical audience IDs', async () => {
  const entry = id => ({
    id,wordpressId:id,type:'recit',title:'Récit ' + id,url:'https://heritage-libanais.fr/recit-' + id + '/',
    publishedAt:'2026-11-04T12:00:00+01:00',
  });
  const historical = {
    id:-20261128,wordpressId:129,type:'evenement',title:'Rencontre historique',url:'https://heritage-libanais.fr/rencontre/',
    publishedAt:'2026-10-04T12:00:00+02:00',eventDate:'2026-11-28T16:00:00+01:00',
    registrationSource:'external',registrationUrl:'https://www.helloasso.com/rencontre',
  };
  const cursors = [];
  const posts = await fetchPublishedContent(async input => {
    const before = new URL(input).searchParams.get('before');
    cursors.push(before);
    if (before === null) {
      return Response.json({version:1,items:Array.from({length:100},(_, index)=>entry(index+201)),nextBeforeId:201});
    }
    if (before === '201') return Response.json({version:1,items:[],nextBeforeId:150});
    return Response.json({version:1,items:[entry(140),historical],nextBeforeId:null});
  }, {includePastEvents:true});
  assert.deepEqual(cursors,[null,'201','150']);
  assert.equal(posts.length,102);
  assert.equal(posts.find(item=>item.id===historical.id)?.registrationUrl,historical.registrationUrl);
  await assert.rejects(() => fetchPublishedContent(async () =>
    Response.json({version:1,items:[],nextBeforeId:1})), /pagination/);
});

test('older WordPress installs fall back to the public posts feed, including its second page', async () => {
  const calls = [];
  const posts = await fetchPublishedContent(async input => {
    const path = new URL(input);
    calls.push(path.search);
    if (path.pathname.endsWith('/catalogue')) return Response.json({code:'rest_no_route'}, {status:404});
    const page = path.searchParams.get('page');
    return Response.json([{
      id:Number(page), link:'https://heritage-libanais.fr/recit-' + page + '/',
      title:{rendered:'Récit ' + page},content:{rendered:'<section class="editorial-carousel"></section>'},
    }],{headers:{'X-WP-TotalPages':'2'}});
  });
  assert.equal(calls.length,3);
  assert.deepEqual(posts.map(post=>post.id),[1,2]);
});
