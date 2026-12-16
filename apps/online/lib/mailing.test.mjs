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
    return Response.json(freshPosts);
  };
  assert.deepEqual(await fetchPublishedContent(fetchCatalog), []);
  freshPosts = [post];
  const [event] = await fetchPublishedContent(fetchCatalog);
  assert.equal(event.id, post.id);
  assert.equal(event.venue, 'Lieu fictif');
  assert.equal(event.registrationSource, 'wordpress');
  assert.equal(event.registrationUrl, post.link + '#inscription');
});
