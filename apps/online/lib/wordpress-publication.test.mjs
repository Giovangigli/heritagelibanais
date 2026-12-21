import test from 'node:test';
import assert from 'node:assert/strict';
import {renderStoryPreview} from '../public/private-studio/studio-publication-page.mjs';
import {eventDateTime,wordpressPostFromProposal,publishWordPressPost,trashWordPressPost,restoreWordPressPost,verifyWordPressToken} from './wordpress-publication.mjs';

const slug='studio-0123456789abcdef01234567';
const story={basis:{sourceText:'Un texte <à relire>.\n\nSecond paragraphe.',sources:'Archive & livre',contentType:'recit'},output:{title:'Un récit',summary:'Résumé du récit.',contentType:'recit'}};

test('WordPress article keeps source paragraphs, escapes HTML and identifies the Récit for mailing',()=>{
  const post=wordpressPostFromProposal(story,slug);
  assert.equal(post.status,'publish');
  assert.match(post.content,/class="container editorial-carousel/);
  assert.match(post.content,/&lt;à relire&gt;/);
  assert.match(post.content,/Archive &amp; livre/);
  assert(!post.content.includes('<à relire>'));
  const edited=wordpressPostFromProposal({...story,output:{...story.output,slides:[{title:'Un récit',body:''},{title:'La suite',body:'Texte validé par Joseph.'}]}},slug);
  assert.match(edited.content,/Texte validé par Joseph/);
  assert(!edited.content.includes('Un texte &lt;à relire&gt;'));
});

test('approved story composition is published as cards with their assigned images',async()=>{
  const composition={
    contrat:'hl.composition.2',type:'recit',pratique:[],alertes:[],
    textes:[{id:'title',role:'titre',texte:'Couverture validée',separateur:''},
      {id:'body',role:'corps',texte:'Texte de la deuxième carte.',separateur:''}],
    cartes:[
      {id:'cover',gabarit:'couverture',fond:'sand',blocs:['title'],medias:[],champs:[]},
      {id:'second',gabarit:'colonnes',fond:'sage',relief:'filet',blocs:['body'],
        medias:[{media_id:'assigned',alt:'Légende alternative',fit:'cover'}],champs:[]},
    ],
  };
  const proposal={...story,output:{...story.output,composition,
    slides:[{title:'Ancienne copie du titre'},{body:'Ancienne copie du texte'}]}};
  let content;
  const fetchImpl=async(url,options)=>{
    if(options.method==='GET')return Response.json([]);
    if(url.endsWith('/media')){
      const name=options.body.get('file').name;
      return Response.json({id:name==='assigned.jpg'?72:73,source_url:'https://heritage-libanais.fr/'+name});
    }
    ({content}=JSON.parse(options.body));
    return Response.json({id:36,status:'publish',link:'https://heritage-libanais.fr/test/'});
  };
  const image={bytes:new Uint8Array([1]),contentType:'image/jpeg',alt:'Image',credit:''};
  await publishWordPressPost('token',proposal,slug,fetchImpl,[
    {...image,mediaId:'unused',name:'unused.jpg'},
    {...image,mediaId:'assigned',name:'assigned.jpg',credit:'Crédit facultatif'},
  ]);
  assert.match(content,/class="editorial-track" data-carousel-track/);
  const cards=content.match(/<article[^>]+data-slide[^>]*>.*?<\/article>/gs);
  assert.equal(cards.length,2);
  assert.match(cards[0],/studio-card-sand[^>]*>.*Couverture validée/s);
  assert.doesNotMatch(cards[0],/assigned\.jpg/);
  assert.match(cards[1],/studio-card-colonnes .*studio-card-filet/);
  assert.match(cards[1],/Texte de la deuxième carte/);
  assert.match(cards[1],/class="[^"]*studio-image-cover"[^>]*>.*assigned\.jpg" alt="Légende alternative"/s);
  assert.match(cards[1],/<figcaption>Crédit facultatif<\/figcaption>/);
  assert.doesNotMatch(content,/Ancienne copie|unused\.jpg/);
});

test('the active Studio preview matches the published card and the cover follows its assigned image',()=>{
  const basis={...story.basis,mediaMode:'photos',media:[{id:'inside',name:'Archive'},{id:'cover',name:'Couverture'}]};
  const output={...story.output,slides:[
    {title:'Couverture',layout:'cover',mediaIds:['cover']},
    {title:'Archive',body:'Récit relu',layout:'split',mediaIds:['inside']},
  ]};
  const media=[
    {id:17,mediaId:'inside',url:'https://example.test/archive.jpg'},
    {id:18,mediaId:'cover',url:'https://example.test/cover.jpg'},
  ];
  const proposal={basis,output};
  const post=wordpressPostFromProposal(proposal,slug,media);
  assert.equal(post.featured_media,18);
  const matchCards=html=>html.match(/<article[^>]+data-slide[^>]*>.*?<\/article>/gs);
  const cards=matchCards(post.content);
  assert.deepEqual(matchCards(renderStoryPreview(proposal,media)),cards);
  const withoutCover={basis,output:{...output,slides:[{...output.slides[0],mediaIds:[]},output.slides[1]]}};
  assert.equal(wordpressPostFromProposal(withoutCover,slug,media).featured_media,undefined);
});

test('portrait cards keep text before the image when the two columns stack',()=>{
  const proposal={basis:{...story.basis,mediaMode:'photos',media:[{id:'portrait',name:'Portrait'}]},output:{...story.output,slides:[
    {title:'Couverture',layout:'cover'},
    {body:'Texte avant le portrait',layout:'image-top',mediaIds:['portrait']},
  ]}};
  const media=[{mediaId:'portrait',url:'https://example.test/portrait.jpg'}];
  const portraitCard=/<article[^>]+studio-card-image_haut[^>]*>.*<div class="new-slide-copy">.*Texte avant le portrait.*<div class="new-slide-media-group">.*portrait\.jpg/s;
  assert.match(renderStoryPreview(proposal,media),portraitCard);
  assert.match(wordpressPostFromProposal(proposal,slug,media).content,portraitCard);
});

test('French event date becomes a dated WordPress event that mailing can identify',()=>{
  const event={startDate:'22 novembre 2026',startTime:'18 h 30',venue:'Paris'};
  assert.equal(eventDateTime(event),'2026-11-22T18:30:00+01:00');
  const post=wordpressPostFromProposal({basis:{...story.basis,contentType:'evenement',event},output:{...story.output,contentType:'evenement',event}},slug);
  assert.match(post.content,/class="event-hero/);
  assert.match(post.content,/datetime="2026-11-22T18:30:00\+01:00"/);
  assert.throws(()=>eventDateTime({...event,startDate:'31 février 2026'}),/invalide/);
});

test('publication checks for an existing slug before creating a post and Trash is recoverable',async()=>{
  const calls=[];
  const fetchImpl=async(url,options)=>{calls.push({url,options});
    if(options.method==='GET')return Response.json([]);
    if(options.method==='POST')return Response.json({id:35,status:'publish',link:'https://heritage-libanais.fr/un-recit/'});
    return Response.json({id:35,status:'trash'});
  };
  const post=await publishWordPressPost('token',story,slug,fetchImpl);
  assert.equal(post.id,35);
  assert.equal(JSON.parse(calls[1].options.body).slug,slug);
  assert.equal((await trashWordPressPost('token',35,fetchImpl)).status,'trash');
  assert.match(calls.at(-1).url,/force=false$/);
});
test('approved image is uploaded before the article and becomes its featured image',async()=>{
  const calls=[];
  const fetchImpl=async(url,options)=>{calls.push({url,options});
    if(options.method==='GET')return Response.json([]);
    if(url.endsWith('/media'))return Response.json({id:72,source_url:'https://heritage-libanais.fr/wp-content/uploads/cedre.jpg'});
    return Response.json({id:36,status:'publish',link:'https://heritage-libanais.fr/cedre/'});
  };
  await publishWordPressPost('token',story,slug,fetchImpl,[{bytes:new Uint8Array([1,2,3]),contentType:'image/jpeg',name:'cedre.jpg',alt:'Un cèdre',credit:'Photo autorisée'}]);
  const post=JSON.parse(calls.at(-1).options.body);
  assert.equal(post.featured_media,72);
  assert.match(post.content,/Photo autorisée/);
  assert.match(post.content,/cedre.jpg/);
});
test('site application password verifies the user and posts, then publishes and trashes through the site API',async()=>{
  const connection={type:'application-password',username:'studio.owner',password:'abcd efgh ijkl mnop qrst uvwx'};
  const calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    assert.equal(options.headers.Authorization,`Basic ${btoa(`${connection.username}:${connection.password}`)}`);
    assert.match(url,/^https:\/\/heritage-libanais\.fr\/wp-json\/wp\/v2\//);
    if(url.includes('/users/me'))return Response.json({id:3});
    if(options.method==='GET')return Response.json([]);
    if(options.method==='POST')return Response.json({id:44,status:'publish',link:'https://heritage-libanais.fr/test-studio/'});
    return Response.json({id:44,status:'trash'});
  };
  assert.equal(await verifyWordPressToken(connection,fetchImpl),true);
  assert.equal((await publishWordPressPost(connection,story,slug,fetchImpl)).id,44);
  assert.equal((await trashWordPressPost(connection,44,fetchImpl)).status,'trash');
  assert.equal((await restoreWordPressPost(connection,44,fetchImpl)).status,'publish');
  assert.equal(JSON.parse(calls.at(-1).options.body).status,'publish');
  assert.equal(calls.length,6);
});

test('the site event page uses one image and the editor’s explicit registration choice',async()=>{
  const {renderEventPage}=await import('../public/private-studio/studio-event-page.mjs');
  const event={startDate:'2026-11-28',startTime:'16:00',venue:'Paris',registrationMode:'site'};
  const proposal={basis:{contentType:'evenement',sourceText:'Programme & description',event},output:{contentType:'evenement',siteEvent:true,title:'Rencontre',event}};
  const images=[{id:1,url:'https://heritage-libanais.fr/affiche.png'},{id:2,url:'https://heritage-libanais.fr/vieux.jpg'}];
  const post=wordpressPostFromProposal(proposal,'studio-123456789012345678901234',images);
  assert.match(post.content,/<h1>Rencontre<\/h1>/);
  assert.match(post.content,/Programme &amp; description/);
  assert.match(post.content,/\[hl_event_registration\]/);
  assert.doesNotMatch(post.content,/vieux\.jpg/);
  const preview=renderEventPage(proposal,images[0],{preview:true});
  assert.match(preview,/Confirmer mon inscription/);
  assert.doesNotMatch(preview,/\[hl_event_registration\]/);
  const withIcon={...proposal,basis:{...proposal.basis,eventIcon:'cedar'}};
  const iconPost=wordpressPostFromProposal(withIcon,'studio-123456789012345678901234',images);
  assert.match(iconPost.content,/studio-event-icon-cedar/);
  assert.match(iconPost.content,/\[hl_studio_event_icon name="cedar"\]/);
  assert.equal(iconPost.featured_media,1);
  assert.match(iconPost.content,/affiche\.png/);
  const iconPreview=renderEventPage(withIcon,images[0],{preview:true});
  assert.match(iconPreview,/pictogram-cedar\.svg/);
  assert.match(iconPreview,/affiche\.png/);
  assert.match(iconPreview,/studio-event-heading-icon/);
  assert.equal((iconPreview.match(/<img /g)||[]).length,2);
  const iconOnly=renderEventPage(withIcon,undefined,{preview:true});
  assert.equal((iconOnly.match(/<img /g)||[]).length,1);
  assert.match(iconOnly,/pictogram-cedar\.svg/);
  assert.doesNotMatch(iconOnly,/affiche\.png/);
  assert.equal((renderEventPage(proposal,undefined,{preview:true}).match(/<img /g)||[]).length,0);
  assert.equal((preview.match(/<img /g)||[]).length,1);
  for(const mode of ['none','external']){
    event.registrationMode=mode;
    event.registrationUrl='https://example.org/places';
    const content=wordpressPostFromProposal(proposal,'studio-123456789012345678901234').content;
    assert.doesNotMatch(content,/\[hl_event_registration\]/);
    assert.equal(content.includes('href="https://example.org/places"'),mode==='external');
  }
});

test('a reserved draft and its transferred attachment survive lost WordPress responses', async () => {
  const credential = {type:'application-password',username:'studio.owner',password:'fixture-password-1234'};
  const dossierKey = 'a'.repeat(64);
  const placeholder = 'hl-studio-reservation-' + dossierKey;
  const publishedSlug = 'un-recit-2';
  const image = {mediaId:'photo',bytes:new Uint8Array([1,2,3]),name:'recit.jpg',contentType:'image/jpeg',alt:'Un cèdre'};
  let attachment;
  let mediaTransfers = 0;
  let postStatus = 'draft';
  const publishPayloads = [];
  const fetchImpl = async (input, options) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/publication-reservations')) {
      assert.deepEqual(JSON.parse(options.body), {key:dossierKey,kind:'recit',title:'Un récit'});
      return Response.json({id:62,status:postStatus,slug:postStatus === 'draft' ? placeholder : publishedSlug,slug_base:'un-recit'});
    }
    if (url.pathname.endsWith('/posts')) {
      assert.equal(options.method, 'GET');
      assert.equal(url.searchParams.get('slug'), slug);
      return Response.json([]);
    }
    if (url.pathname.endsWith('/media')) {
      if (options.method === 'GET') return Response.json(attachment ? [attachment] : []);
      mediaTransfers++;
      attachment = {id:71,slug:options.body.get('slug'),source_url:'https://heritage-libanais.fr/recit.jpg',mime_type:'image/jpeg'};
      throw new Error('Response lost after successful media transfer');
    }
    assert.equal(url.pathname, '/wp-json/wp/v2/posts/62');
    const payload = JSON.parse(options.body);
    publishPayloads.push(payload);
    if (postStatus === 'draft') {
      assert.equal(payload.slug, 'un-recit');
      assert.equal(payload.status, 'publish');
      postStatus = 'publish';
      throw new Error('Response lost after successful publication');
    }
    assert.equal('slug' in payload, false);
    assert.equal('status' in payload, false);
    return Response.json({id:62,status:postStatus,slug:publishedSlug,link:'https://heritage-libanais.fr/un-recit-2/'});
  };

  const publish = () => publishWordPressPost(credential, story, slug, fetchImpl, [image], null, {dossierKey});
  await assert.rejects(publish(), /transfert/);
  await assert.rejects(publish(), /ne répond pas/);
  const recovered = await publish();
  assert.equal(recovered.id, 62);
  assert.equal(recovered.slug, publishedSlug);
  assert.equal(recovered.reserved, true);
  assert.equal(mediaTransfers, 1);
  assert.deepEqual(publishPayloads.map(payload => payload.featured_media), [71, 71]);
});

test('missing reservation support stops application-password creation while OAuth retains the legacy path', async () => {
  const credential = {type:'application-password',username:'studio.owner',password:'fixture-password-1234'};
  const options = {dossierKey:'b'.repeat(64)};
  let writes = 0;
  const fetchImpl = async (url, init) => {
    if (init.method === 'GET') return Response.json([]);
    if (url.endsWith('publication-reservations')) return Response.json({code:'rest_no_route'}, {status:404});
    writes++;
    assert.equal(JSON.parse(init.body).slug, slug);
    return Response.json({id:36,status:'publish',link:'https://heritage-libanais.fr/' + slug + '/'});
  };
  await assert.rejects(publishWordPressPost(credential,story,slug,fetchImpl,[],null,options), /module WordPress/);
  assert.equal(writes, 0);
  assert.equal((await publishWordPressPost('token',story,slug,fetchImpl,[],null,options)).id, 36);
  assert.equal(writes, 1);
});

test('the preview and WordPress use the same escaped editorial sources and image credits', () => {
  const sources = 'Archives & fonds familial\n\nDocument <à consulter>';
  const proposal = {...story,basis:{...story.basis,sources}};
  const images = [
    {id:81,mediaId:'one',url:'https://example.test/a.jpg',credit:'Photographie & provenance'},
    {id:82,mediaId:'two',url:'https://example.test/b.jpg'},
  ];
  const render = (dossier,html) => {
    const preview = renderStoryPreview(dossier,images);
    const published = wordpressPostFromProposal(dossier,slug,images).content;
    assert.equal(preview.match(/<section class="carousel-source-notes">.*?<\/section>/s)?.[0],
      published.match(/<section class="carousel-source-notes">.*?<\/section>/s)?.[0]);
    assert.match(preview,html);
    assert.match(published,html);
    return preview;
  };
  const expected = /<h2>Sources<\/h2>.*Archives &amp; fonds familial.*Document &lt;à consulter&gt;/s;
  const preview = render(proposal,expected);
  assert.deepEqual(preview.match(/<figcaption>.*?<\/figcaption>/g), ['<figcaption>Photographie &amp; provenance</figcaption>']);
  assert.doesNotMatch(renderStoryPreview({...proposal,basis:{...proposal.basis,sources:'  '}},images), /carousel-source-notes/);
});
