import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {handleStudioRequest as handleRequest,encryptToken,decryptToken} from './studio-api.mjs';
import {buildCompositionInput,compositionToLegacy,ensureComposition,STORY_EDITORIAL_INSTRUCTION,STORY_EDITORIAL_REQUEST_ID} from '../public/private-studio/composition-v2.mjs';
import {emptyState,saveDossier,createProposal,markReady} from '../public/private-studio/studio-model.mjs';
const origin='https://studio.example';
const user={userId:'owner',email:'owner@example.org'};
const editor={userId:'editor',email:'editor@example.org'};
const token='test-studio-token-123456789';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==', 'base64');
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
const webp = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAgA0JaQAA3AA/vv9UAA=', 'base64');
const handleStudioRequest=(request,env,user,options)=>handleRequest(request,env,user,{localDevelopment:true,...options});
function configureWorkspace(env){
  Object.assign(env,{
    STUDIO_OWNER_EMAIL:'owner@example.org',STUDIO_OWNER_USER_ID:'owner',
    STUDIO_EDITOR_EMAILS:' Editor@Example.org ',
  });
}
function setup(){
  const sql=new DatabaseSync(':memory:');
  for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())sql.exec(readFileSync(new URL(`../drizzle/${name}`,import.meta.url),'utf8'));
  const objects=new Map();
  const env={
    STUDIO_CONNECTION_KEY:Buffer.alloc(32,7).toString('base64'),
    DB:{prepare(query){return {bind(...args){return {
      first:async()=>sql.prepare(query).get(...args)||null,
      all:async()=>({results:sql.prepare(query).all(...args)}),
      run:async()=>({meta:{changes:Number(sql.prepare(query).run(...args).changes)}}),
    };}};}},
    BUCKET:{
      put:async(key,bytes,options)=>objects.set(key,{bytes,options}),
      get:async key=>{const item=objects.get(key);return item?{body:item.bytes,httpMetadata:item.options.httpMetadata,arrayBuffer:async()=>new Response(item.bytes).arrayBuffer()}:null;},
    },
  };
  return {env,sql,objects};
}
function request(path,method='GET',body,headers={}){return new Request(origin+path,{method,headers:{...(method==='GET'?{}:{origin,'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});}
const missingJob=()=>Response.json({ok:false,code:'job_not_found',error:'Introuvable.'});
test('requests require identity and same-origin writes before accessing storage or n8n',async()=>{
  const fail=()=>{throw new Error('Unexpected access');};const env={DB:{prepare:fail}};
  assert.equal((await handleStudioRequest(request('/api/status'),env,null,{fetchImpl:fail})).status,401);
  assert.equal((await handleStudioRequest(request('/api/setup','POST',{token},{origin:'https://other.example'}),env,user,{fetchImpl:fail})).status,403);
});
test('hosted Studio denies access before touching storage when the owner email is missing or blank',async()=>{
  const unexpected=()=>assert.fail('Accessed storage or a provider without an owner');
  for(const ownerEmail of [undefined,'   ']){
    const env={STUDIO_OWNER_EMAIL:ownerEmail,DB:{prepare:unexpected}};
    const response=await handleRequest(request('/api/access'),env,user,{fetchImpl:unexpected});
    assert.equal(response.status,403);
  }
});
test('personal WordPress access uses only its own connection',async()=>{
  const {env,sql}=setup();
  env.WORDPRESS_ACCESS_TOKEN='shared-wordpress-token';
  const statusRequest=request('/api/publication/status');
  let calls=0;
  const fetchImpl=async(_url,options)=>{
    calls++;
    assert.equal(options.headers.Authorization,'Bearer personal-wordpress-token');
    return Response.json([]);
  };
  const missing=await handleStudioRequest(statusRequest,env,user,{fetchImpl});
  assert.deepEqual(await missing.json(),{connected:false,reason:'missing',managed:false});
  assert.equal(calls,0);
  const saved=await encryptToken('personal-wordpress-token',env);
  sql.prepare('INSERT INTO studio_connections VALUES (?,?,?)').run('wordpress:'+user.userId,saved,'now');
  const connected=await handleStudioRequest(statusRequest,env,user,{fetchImpl});
  assert.deepEqual(await connected.json(),{connected:true,reason:null,managed:false});
  assert.equal(calls,1);
});
test('a connection checks only a poll, encrypts its token and never exposes it in status',async()=>{
  const {env,sql}=setup();const calls=[];
  const response=await handleStudioRequest(request('/api/setup','POST',{token}),env,user,{fetchImpl:async(url,options)=>{calls.push({url,options});return missingJob();}});
  assert.equal(response.status,200);assert.equal(JSON.parse(calls[0].options.body).transport.action,'poll');
  assert.equal(calls[0].options.headers['X-Heritage-Studio-Token'],token);
  const stored=sql.prepare('SELECT encrypted_token FROM studio_connections').get().encrypted_token;
  assert(!stored.includes(token));assert.equal(await decryptToken(stored,env),token);
  const status=await(await handleStudioRequest(request('/api/status'),env,user,{fetchImpl:missingJob})).json();assert.equal(status.connected,true);assert.equal(status.status,'ready');assert(!JSON.stringify(status).includes(token));
  const other=await(await handleStudioRequest(request('/api/status'),env,{userId:'other'})).json();assert.equal(other.connected,false);
});
test('rejected credentials do not replace a working connection',async()=>{
  const {env,sql}=setup();const stored=await encryptToken(token,env);sql.prepare('INSERT INTO studio_connections VALUES (?,?,?)').run(user.userId,stored,'now');
  const result=await handleStudioRequest(request('/api/setup','POST',{token:'wrong-credential-12345'}),env,user,{fetchImpl:async()=>new Response('',{status:403})});
  assert.equal(result.status,401);assert.equal(sql.prepare('SELECT encrypted_token FROM studio_connections').get().encrypted_token,stored);
});
test('concurrent session saves cannot overwrite a newer version and users remain isolated',async()=>{
  const {env}=setup();const state={schema:1,dossier:{sourceText:'Texte manuel.'},proposals:[],history:[]};
  let result=await handleStudioRequest(request('/api/session','PUT',{state,revision:0}),env,user);assert.equal(result.status,200);
  const divergent={...state,dossier:{sourceText:'Saisie dans un autre onglet.'}};
  const rejected=await handleStudioRequest(request('/api/session','PUT',{state:divergent,revision:0}),env,user);
  assert.equal(rejected.status,409);
  assert.equal((await rejected.json()).code,'session_conflict');
  const saved=await(await handleStudioRequest(request('/api/session'),env,user)).json();assert.deepEqual(saved.state,state);assert.equal(saved.revision,1);
  assert.equal((await(await handleStudioRequest(request('/api/session'),env,{userId:'other'})).json()).state,null);
});
test('images persist separately and another visitor cannot retrieve them',async()=>{
  const {env}=setup();const image=new Uint8Array(png);
  const put=new Request(origin+'/api/media/photo-1',{method:'PUT',headers:{origin,'Content-Type':'image/png'},body:image});
  assert.equal((await handleStudioRequest(put,env,user)).status,200);
  const restored=await handleStudioRequest(request('/api/media/photo-1'),env,user);assert.deepEqual(new Uint8Array(await restored.arrayBuffer()),image);
  assert.equal((await handleStudioRequest(request('/api/media/photo-1'),env,{userId:'other'})).status,404);
});
test('media PUT validates image signatures and leaves the previous object intact on rejection', async () => {
  const { env, objects } = setup();
  const url = '/api/media/photo';
  const put = (type, body) => handleStudioRequest(new Request(origin + url, {
    method: 'PUT', headers: { origin, 'Content-Type': type }, body,
  }), env, user);

  assert.equal((await put('image/png', png)).status, 200);
  const original = objects.get(user.userId + '/media/photo');
  for (const [type, body, status] of [
    ['image/svg+xml', '<svg/>', 415],
    ['image/png', '<svg/>', 415],
    ['image/png', jpeg, 415],
    ['image/webp', webp.subarray(0, 20), 415],
    ['image/png', new Uint8Array(), 400],
    ['image/png', new Uint8Array(10 * 1024 * 1024 + 1), 413],
  ]) {
    assert.equal((await put(type, body)).status, status);
    assert.equal(objects.get(user.userId + '/media/photo'), original);
    assert.equal(objects.size, 1);
  }
  for (const [type, body] of [['image/jpeg', jpeg], ['image/webp', webp]]) {
    assert.equal((await put(type, body)).status, 200);
    assert.equal((await handleStudioRequest(request(url), env, user)).headers.get('Content-Type'), type);
  }

  await env.BUCKET.put(user.userId + '/media/legacy', '<svg/>', { httpMetadata: { contentType: 'image/svg+xml' } });
  assert.equal(await (await handleStudioRequest(request('/api/media/legacy'), env, user)).text(), '<svg/>');
});

test('managed access scopes drafts and media to the workspace and credential setup to its owner',async()=>{
  const {env}=setup();configureWorkspace(env);
  const state={schema:1,dossier:{sourceText:'Dossier commun.'},proposals:[],history:[]};
  assert.equal((await handleStudioRequest(request('/api/session','PUT',{state,revision:0}),env,user)).status,200);
  const shared=await(await handleStudioRequest(request('/api/session'),env,editor)).json();
  assert.deepEqual(shared.state,state);
  const image=new Uint8Array(png);
  const put=new Request(origin+'/api/media/photo-1',{method:'PUT',headers:{origin,'Content-Type':'image/png'},body:image});
  assert.equal((await handleStudioRequest(put,env,editor)).status,200);
  const restored=await handleStudioRequest(request('/api/media/photo-1'),env,user);
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()),image);
  assert.equal((await handleStudioRequest(request('/api/session'),env,{userId:'outsider',email:'outsider@example.org'})).status,403);
  assert.equal((await handleStudioRequest(request('/api/session'),env,{...user,userId:'different-owner'})).status,403);
  assert.equal((await handleStudioRequest(request('/api/setup','POST',{token}),env,editor,{fetchImpl:missingJob})).status,200);
  const ownerAccess=await(await handleStudioRequest(request('/api/access'),env,user)).json();
  const editorAccess=await(await handleStudioRequest(request('/api/access'),env,editor)).json();
  assert.equal(ownerAccess.role,'owner');
  assert.equal(editorAccess.role,'admin');
  assert.equal(editorAccess.canManageConnections,true);
  assert.equal(editorAccess.canScheduleMailing,true);
  assert.notEqual(ownerAccess.storageScope,editorAccess.storageScope);
  assert(!JSON.stringify(editorAccess).includes(editor.email));
});
test('shared n8n access is gated by managed mode and verifies the actual production workflow',async()=>{
  const {env,sql}=setup();env.N8N_STUDIO_WEBHOOK_TOKEN=token;
  let calls=0;
  const options={fetchImpl:async(_url,init)=>{
    calls++;
    assert.equal(init.headers['X-Heritage-Studio-Token'],token);
    assert.equal(JSON.parse(init.body).transport.action,'poll');
    return Response.json({code:'job_not_found'},{status:404});
  }};
  const personal=await(await handleStudioRequest(request('/api/status'),env,user,options)).json();
  assert.equal(personal.status,'setup');assert.equal(calls,0);
  configureWorkspace(env);
  const ownerToken=await encryptToken('old-owner-token',env);
  sql.prepare('INSERT INTO studio_connections VALUES (?,?,?)').run(user.userId,ownerToken,'now');
  const shared=await(await handleStudioRequest(request('/api/status'),env,editor,options)).json();
  assert.equal(shared.status,'ready');assert.equal(calls,1);
  const rejected=await(await handleStudioRequest(request('/api/status'),env,editor,{fetchImpl:async()=>new Response('',{status:403})})).json();
  assert.equal(rejected.status,'unavailable');assert.equal(rejected.reason,'rejected');
  delete env.N8N_STUDIO_WEBHOOK_TOKEN;
  const fallback=await(await handleStudioRequest(request('/api/status'),env,editor,{fetchImpl:async(_url,init)=>{
    assert.equal(init.headers['X-Heritage-Studio-Token'],'old-owner-token');return missingJob();
  }})).json();
  assert.equal(fallback.status,'ready');
});
test('the real asynchronous acknowledgment passes unchanged without revealing the token',async()=>{
  const {env}=setup();configureWorkspace(env);env.N8N_STUDIO_WEBHOOK_TOKEN=token;
  const job={contrat:'hl.studio.job.1',ticket:'job-ticket',statut:'en_cours',requete_id:'r1',base_version:'v1'};
  const ack={ok:true,output:{title:'Composition en cours',summary:'Reçue.',cards:'En cours.',caption:'',compositionResponse:job}};
  const payload={schema:1,dossier:{sourceText:'Titre : Les temples\n\nTexte à composer.'},photos:[],transport:{action:'start',ticket:'job-ticket'}};
  const result=await handleStudioRequest(request('/api/intake','POST',payload),env,user,{fetchImpl:async(url,options)=>{assert.equal(url,'https://giovangigli.app.n8n.cloud/webhook/heritage-studio-draft');assert.equal(options.headers['X-Heritage-Studio-Token'],token);return Response.json(ack,{status:202});}});
  const body=await result.json();assert.equal(result.status,200);assert.deepEqual(body.output.compositionResponse,job);assert(!JSON.stringify(body).includes(token));
});
test('bad input is rejected before any generation and n8n errors preserve their job code',async()=>{
  const {env}=setup();configureWorkspace(env);env.N8N_STUDIO_WEBHOOK_TOKEN=token;let calls=0;
  const options={fetchImpl:async()=>{calls++;return Response.json({ok:false,code:'job_expired',error:'Suivi expiré.'});}};
  assert.equal((await handleStudioRequest(request('/api/intake','POST',{schema:2,photos:[]}),env,user,options)).status,400);assert.equal(calls,0);
  const result=await handleStudioRequest(request('/api/intake','POST',{schema:1,dossier:{sourceText:'Suivi'},photos:[],transport:{action:'poll',ticket:'job-ticket'}}),env,user,options);
  assert.equal((await result.json()).code,'job_expired');assert.equal(calls,1);
});
test('story composition forwards ten photos and rejects eleven before contacting n8n', async () => {
  const {env}=setup();
  configureWorkspace(env);
  env.N8N_STUDIO_WEBHOOK_TOKEN=token;
  const dossier={title:'Le cèdre',sourceText:'Le cèdre est un symbole du Liban.'};
  const photos=Array.from({length:11},(_,index)=>({id:`photo-${index+1}`,name:`Photo ${index+1}`,selected:true,previewDataUrl:'data:image/jpeg;base64,'+jpeg.toString('base64')}));
  let calls=0;
  const compose=selected=>handleStudioRequest(request('/api/intake','POST',{
    schema:2,dossier,photos:selected,entreeComposition:buildCompositionInput({dossier,photos:selected}),
  }),env,user,{
    fetchImpl:async(_url,{body})=>{
      calls++;
      const payload=JSON.parse(body);
      assert.deepEqual(payload.photos,photos.slice(0,10));
      assert.equal(payload.entreeComposition.medias.length,10);
      return Response.json({output:{title:dossier.title,summary:dossier.sourceText,cards:'Deux cartes.',caption:''}});
    },
  });
  const accepted=await compose(photos.slice(0,10));
  assert.equal(accepted.status,200);
  assert.equal((await accepted.json()).receivedPhotos,10);
  assert.equal((await compose(photos)).status,400);
  assert.equal(calls,1);
});
test('a story with no recognized title gets an actionable message without a model call', async () => {
  const {env}=setup();
  configureWorkspace(env);
  env.N8N_STUDIO_WEBHOOK_TOKEN=token;
  const dossier={sourceText:'Un paragraphe sans titre.'};
  const entreeComposition=buildCompositionInput({dossier});
  let calls=0;
  const result=await handleStudioRequest(request('/api/intake','POST',{schema:2,dossier,entreeComposition,photos:[]}),env,user,{
    fetchImpl:async()=>{calls++;return missingJob();},
  });
  assert.equal(result.status,400);
  assert.match((await result.json()).error,/Titre du récit/);
  assert.equal(calls,0);
});
test('AI retouch requests stop at the Studio before reaching n8n', async () => {
  const {env}=setup();
  configureWorkspace(env);
  env.N8N_STUDIO_WEBHOOK_TOKEN=token;
  const dossier={title:'Le cèdre',sourceText:'Le cèdre est un symbole du Liban.'};
  const currentOutput={title:dossier.title,slides:[{layout:'cover',title:dossier.title},{layout:'text',body:dossier.sourceText}]};
  const entreeComposition=buildCompositionInput({dossier,currentOutput,mode:'revision',instruction:'Raccourcis le texte.'});
  let calls=0;
  const result=await handleStudioRequest(request('/api/intake','POST',{schema:2,dossier,entreeComposition,photos:[]}),env,user,{
    fetchImpl:async()=>{calls++;return missingJob();},
  });
  assert.equal(result.status,400);
  assert.match((await result.json()).error,/directement dans l’aperçu/);
  assert.equal(calls,0);
});
test('shared admins can change the editorial prompt used for the shared workspace’s next story', async () => {
  const {env}=setup();
  configureWorkspace(env);
  env.N8N_STUDIO_WEBHOOK_TOKEN=token;
  const settings='/api/story-settings';
  const load=()=>handleStudioRequest(request(settings),env,user);
  const outsider={userId:'outsider',email:'outsider@example.org'};
  const save=(prompt,actor=user)=>handleStudioRequest(request(settings,'POST',{prompt}),env,actor);
  assert.equal((await (await load()).json()).prompt,STORY_EDITORIAL_INSTRUCTION);
  assert.equal((await handleStudioRequest(request(settings),env,outsider)).status,403);
  assert.equal((await save('Une modification non autorisée.',outsider)).status,403);
  assert.equal((await save('x'.repeat(4001))).status,400);
  const prompt='Présente chaque période historique en deux phrases.';
  assert.equal((await (await save(prompt,editor)).json()).prompt,prompt);
  assert.equal((await (await load()).json()).prompt,prompt);

  const dossier={title:'Le cèdre',sourceText:'Le cèdre est un symbole du Liban.'};
  const entreeComposition=buildCompositionInput({dossier});
  const draft={title:dossier.title,summary:dossier.sourceText,cards:'Deux cartes.',caption:''};
  const compose=expected=>handleStudioRequest(request('/api/intake','POST',{
    schema:2,dossier,entreeComposition,photos:[],
  }),env,editor,{
    fetchImpl:async(_url,{body})=>{
      const {consignes_initiales}=JSON.parse(body).entreeComposition;
      assert.equal(consignes_initiales.find(item=>item.id===STORY_EDITORIAL_REQUEST_ID).texte,expected);
      return Response.json({output:draft});
    },
  });
  assert.equal((await compose(prompt)).status,200);
  assert.equal((await (await save(STORY_EDITORIAL_INSTRUCTION)).json()).prompt,STORY_EDITORIAL_INSTRUCTION);
  assert.equal((await compose(STORY_EDITORIAL_INSTRUCTION)).status,200);
});
test('validation publishes once and Studio can move only its tracked post to WordPress Trash',async()=>{
  const {env,sql}=setup();env.WORDPRESS_ACCESS_TOKEN='server-secret';
  configureWorkspace(env);
  const dossier={...emptyState().dossier,title:'Le cèdre',sourceText:'Le cèdre est un symbole du Liban.'};
  const state=markReady(createProposal(saveDossier(emptyState(),dossier)));
  sql.prepare('INSERT INTO studio_sessions VALUES (?,?,?,?)').run(user.userId,JSON.stringify(state),1,'now');
  const calls=[];
  const fetchImpl=async(url,init)=>{
    calls.push({url,init});assert.equal(init.headers.Authorization,'Bearer server-secret');
    if(init.method==='GET')return Response.json([]);
    if(init.method==='POST')return Response.json({id:151,status:'publish',link:'https://heritage-libanais.fr/le-cedre/'});
    if(init.method==='DELETE')return Response.json({id:151,status:'trash'});
    throw new Error('Unexpected WordPress method');
  };
  const published=await handleStudioRequest(request('/api/publication/publish','POST',{reviewer:'Joseph',revision:1}),env,user,{fetchImpl});
  assert.equal(published.status,200);
  const result=await published.json();assert.equal(result.state.status,'Publié');assert.equal(result.state.draft.wordpressPostId,151);
  assert.equal(calls.filter(call=>call.init.method==='POST').length,1);
  assert.equal((await handleStudioRequest(request('/api/publication/publish','POST',{reviewer:'Joseph',revision:1}),env,user,{fetchImpl})).status,409);
  const list=await(await handleStudioRequest(request('/api/publication/list'),env,user)).json();
  assert.equal(list.posts[0].title,'Le cèdre');
  const trashed=await handleStudioRequest(request('/api/publication/trash','POST',{revision:2,postId:151}),env,user,{fetchImpl});
  assert.equal(trashed.status,200);assert.equal((await trashed.json()).state.status,'Retiré du site');
  assert.match(calls.at(-1).url,/\/posts\/151\?force=false$/);
  assert.equal(sql.prepare('SELECT status FROM studio_wordpress_publications').get().status,'trash');
  assert.equal((await handleStudioRequest(request('/api/publication/trash','POST',{revision:3,postId:151}),env,user,{fetchImpl})).status,403);
});
test('publishing a saved story with an empty summary sends the first nonblank reviewed passage to WordPress',async()=>{
  const {env,sql}=setup();env.WORDPRESS_ACCESS_TOKEN='server-secret';
  configureWorkspace(env);
  const dossier={...emptyState().dossier,title:'Le cèdre',sourceText:'Une introduction.\n\nLe cèdre est un symbole du Liban.'};
  const saved=saveDossier(emptyState(),dossier);
  const comp=ensureComposition(createProposal(saved).proposals[0].output,dossier);
  comp.textes.find(block=>block.role==='corps').texte='';
  const preview=createProposal(saved,{...compositionToLegacy(comp),summary:''});
  sql.prepare('INSERT INTO studio_sessions VALUES (?,?,?,?)').run(user.userId,JSON.stringify(preview),1,'now');
  const posts=[];
  const fetchImpl=async(url,init)=>{
    if(init.method==='GET')return Response.json([]);
    posts.push(JSON.parse(init.body));
    return Response.json({id:151,status:'publish',link:'https://heritage-libanais.fr/le-cedre/'});
  };
  const response=await handleStudioRequest(request('/api/publication/publish','POST',{revision:1,preview}),env,user,{fetchImpl});
  assert.equal(response.status,200);
  const {state}=await response.json();
  assert.equal(state.draft.summary,'Le cèdre est un symbole du Liban.');
  assert.equal(posts.length,1);
  assert.equal(posts[0].excerpt,state.draft.summary);
});
test('a story or event with a photo can publish without credit or rights',async(t)=>{
  for(const type of ['recit','evenement'])await t.test(type,async()=>{
    const {env}=setup();
    configureWorkspace(env);
    env.WORDPRESS_ACCESS_TOKEN='fixture';
    await env.BUCKET.put(user.userId+'/media/visuel',new Uint8Array([137,80,78,71]),{httpMetadata:{contentType:'image/png'}});
    const start=emptyState(type);
    const event={...start.dossier.event,startDate:'2026-12-10',startTime:'18:00',venue:'Salle fictive'};
    const dossier={...start.dossier,title:'Publication de recette',sourceText:'Un texte relu.',event,
      mediaMode:'photos',media:[{id:'visuel',name:'visuel.png',alt:'Visuel fictif',credit:'  '}],
      ...(type==='evenement'?{eventImageId:'visuel'}:{})};
    const saved=saveDossier(start,dossier);
    const preview=type==='evenement'
      ?createProposal(saved,{title:dossier.title,summary:dossier.sourceText,contentType:type,siteEvent:true,event})
      :createProposal(saved);
    let uploaded=false;
    let published=false;
    const fetchImpl=async(url,init)=>{
      if(init.method==='GET')return Response.json([]);
      if(url.endsWith('/media')){
        assert.equal(init.body.has('caption'),false);
        assert.equal(init.body.get('alt_text'),'Visuel fictif');
        uploaded=true;
        return Response.json({id:27,source_url:'https://heritage-libanais.fr/visuel.png'},{status:201});
      }
      const post=JSON.parse(init.body);
      assert.equal(post.featured_media,27);
      assert.match(post.content,/alt="Visuel fictif"/);
      assert.doesNotMatch(post.content,/<figcaption>/);
      published=true;
      return Response.json({id:30,status:'publish',link:'https://heritage-libanais.fr/recette/'},{status:201});
    };
    const result=await handleStudioRequest(request('/api/publication/publish','POST',{revision:0,preview}),env,user,{fetchImpl});
    assert.equal(result.status,200,await result.text());
    assert.equal(uploaded,true);
    assert.equal(published,true);
  });
});

test('shared admins can configure and use the encrypted WordPress connection',async()=>{
  const {env,sql}=setup();configureWorkspace(env);
  const secret='wordpress-test-token-long-enough';
  const fetchImpl=async(_url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer '+secret);
    return Response.json([]);
  };
  assert.equal((await handleStudioRequest(request('/api/publication/setup','POST',{token:secret}),env,editor,{fetchImpl})).status,200);
  const stored=sql.prepare('SELECT encrypted_token FROM studio_connections WHERE user_id = ?').get('wordpress:owner').encrypted_token;
  assert(!stored.includes(secret));
  const status=await(await handleStudioRequest(request('/api/publication/status'),env,editor,{fetchImpl})).json();
  assert.equal(status.connected,true);
  assert(!JSON.stringify(status).includes(secret));
});
test('owner stores a site application password encrypted and status never exposes it',async()=>{
  const {env,sql}=setup();configureWorkspace(env);
  const password='abcd efgh ijkl mnop qrst uvwx';
  const fetchImpl=async(url,options)=>{
    assert.match(url,/^https:\/\/heritage-libanais\.fr\/wp-json\/wp\/v2\//);
    assert.equal(options.headers.Authorization,`Basic ${btoa(`studio.owner:${password}`)}`);
    return url.includes('/users/me')?Response.json({id:3}):Response.json([]);
  };
  const connected=await handleStudioRequest(request('/api/publication/setup','POST',{username:'studio.owner',password}),env,user,{fetchImpl});
  assert.equal(connected.status,200,await connected.clone().text());
  const stored=sql.prepare('SELECT encrypted_token FROM studio_connections WHERE user_id = ?').get('wordpress:owner').encrypted_token;
  assert(!stored.includes(password));
  const status=await(await handleStudioRequest(request('/api/publication/status'),env,editor,{fetchImpl})).json();
  assert.equal(status.connected,true);
  assert(!JSON.stringify(status).includes(password));
});
test('the setup action cannot publish a fictitious post to public WordPress',async()=>{
  const {env,sql}=setup();
  configureWorkspace(env);
  env.WORDPRESS_ACCESS_TOKEN='server-test-token';
  let upstream=0;
  const result=await handleStudioRequest(request('/api/publication/test','POST',{type:'recit'}),env,user,{
    fetchImpl:async()=>{upstream++;return Response.json({});},
  });
  assert.equal(result.status,404);
  assert.equal(upstream,0);
  assert.equal(sql.prepare('SELECT COUNT(*) AS total FROM studio_wordpress_publications').get().total,0);
});
test('an older Studio publication remains removable after a new dossier replaces the current session',async()=>{
  const {env,sql}=setup();env.WORDPRESS_ACCESS_TOKEN='server-secret';
  configureWorkspace(env);
  sql.prepare('INSERT INTO studio_wordpress_publications (slug,user_id,post_id,title,type,url,status,created_at) VALUES (?,?,?,?,?,?,?,?)').run('studio-0123456789abcdef01234567',user.userId,222,'Ancien récit','recit','https://heritage-libanais.fr/ancien/','publish','now');
  const response=await handleStudioRequest(request('/api/publication/trash','POST',{revision:0,postId:222}),env,user,{fetchImpl:async(_url,init)=>{assert.equal(init.method,'DELETE');return Response.json({id:222,status:'trash'});}});
  assert.equal(response.status,200);assert.equal((await response.json()).state,null);
  const list=await(await handleStudioRequest(request('/api/publication/list'),env,user)).json();
  assert.equal(list.posts[0].status,'trash');
  assert.equal((await handleStudioRequest(request('/api/publication/trash','POST',{revision:0,postId:222}),env,{userId:'other'})).status,403);
});


test('publication rejects racing calls and updates the same WordPress post from a reopened dossier',async()=>{
  const {env,sql}=setup();
  configureWorkspace(env);
  env.WORDPRESS_ACCESS_TOKEN='server-test-token';
  const dossier={...emptyState().dossier,title:'Recette récit',sourceText:'Premier texte.'};
  const draft=createProposal(saveDossier(emptyState(),dossier));
  assert.equal((await handleStudioRequest(request('/api/session','PUT',{state:draft,revision:0}),env,user)).status,200);
  const {promise:entered,resolve:notify}=Promise.withResolvers();
  const {promise:finish,resolve:release}=Promise.withResolvers();
  const calls=[];
  const post={id:201,status:'publish',link:'https://heritage-libanais.fr/recette/'};
  const fetchImpl=async(url,init)=>{
    calls.push({url,method:init.method,body:init.body&&JSON.parse(init.body)});
    if(init.method==='GET')return Response.json(url.includes('/posts/201?')?post:[]);
    if(url.endsWith('/posts')){notify();await finish;}
    return Response.json(post);
  };
  const submit=(revision,preview,actor)=>handleStudioRequest(
    request('/api/publication/publish','POST',{revision,preview}),env,actor,{fetchImpl},
  );
  const first=submit(1,draft,user);
  await entered;
  const racing=await submit(1,draft,editor);
  assert.equal(racing.status,409);
  assert.match((await racing.json()).error,/en cours/);
  release();
  const created=await (await first).json();
  assert.equal(created.post.id,201);
  assert.equal((await submit(1,draft,editor)).status,409);
  const reopened=await (await handleStudioRequest(request('/api/publication/dossier/201'),env,editor)).json();
  assert.equal(reopened.state.draft.wordpressPostId,201);
  const changed=createProposal(saveDossier(reopened.state,{...dossier,title:'Recette corrigée',sourceText:'Texte corrigé.'}));
  const saved=await submit(created.revision,changed,editor);
  assert.equal(saved.status,200);
  const updated=await saved.json();
  assert.equal(updated.post.id,201);
  assert.equal(updated.post.url,created.post.url);
  assert.equal(calls.filter(call=>call.method==='POST'&&call.url.endsWith('/posts')).length,1);
  assert.equal(calls.at(-1).url.endsWith('/posts/201'),true);
  assert.equal(calls.at(-1).body.title,'Recette corrigée');
  assert.equal(Object.hasOwn(calls.at(-1).body,'slug'),false);
  assert.equal(sql.prepare('SELECT title FROM studio_wordpress_publications').get().title,'Recette corrigée');
});

test('resaving the same draft from another tab does not invalidate publication',async()=>{
  const {env,sql}=setup();
  configureWorkspace(env);
  env.WORDPRESS_ACCESS_TOKEN='test-credential';
  const initial=emptyState();
  const dossier={...initial.dossier,title:'Récit de recette',sourceText:'Texte à publier.'};
  const state=createProposal(saveDossier(initial,dossier));
  const write=revision=>handleStudioRequest(request('/api/session','PUT',{state,revision}),env,user);
  assert.equal((await (await write(0)).json()).revision,1);
  assert.equal((await (await write(1)).json()).revision,1);
  assert.equal((await (await write(0)).json()).revision,1);
  const fetchImpl=async(_url,init)=>init.method==='GET'?Response.json([]):
    Response.json({id:79,status:'publish',link:'https://heritage-libanais.fr/recette/'});
  const publish=await handleStudioRequest(request('/api/publication/publish','POST',{revision:1,preview:state}),env,user,{fetchImpl});
  const result=await publish.json();
  assert.equal(publish.status,200,result.error);
  assert.equal(result.post.id,79);
  assert.equal(sql.prepare('SELECT revision FROM studio_sessions').get().revision,2);
});

test('weekly statistics use the latest complete Paris week and return only aggregate data',async()=>{
  const env={WORDPRESS_STATS_ACCESS_TOKEN:token};
  const calls=[];
  const fetchImpl=async (url,options)=>{
    const endpoint=new URL(url);
    const date=endpoint.searchParams.get('date');
    calls.push(endpoint);
    assert.equal(options.headers.Authorization,'Bearer '+token);
    assert.equal(new Date(date+'T12:00:00Z').getUTCDay(),0);
    if(endpoint.pathname.endsWith('/visits')){
      assert.equal(endpoint.searchParams.get('quantity'),'2');
      assert.equal(endpoint.searchParams.get('unit'),'week');
      return Response.json({fields:['period','views','visitors'],data:[['2026-12-14',0,0]]});
    }
    return Response.json({days:{[date]:{postviews:[{title:'Accueil',views:6,extra:'private'}]}}});
  };
  assert.equal((await handleStudioRequest(request('/api/statistics/traffic'),env,null,{fetchImpl})).status,401);
  assert.equal(calls.length,0);
  const response=await handleStudioRequest(request('/api/statistics/traffic'),env,user,{fetchImpl});
  assert.equal(response.status,200);
  assert.match(response.headers.get('Cache-Control'),/no-store/);
  const {weeks,pages}=await response.json();
  assert.deepEqual(weeks,[{date:'2026-12-14',views:0,visitors:0}]);
  assert.deepEqual(pages,[{title:'Accueil',views:6}]);
});

test('Jetpack credentials are verified and stored separately from WordPress publishing credentials',async()=>{
  const {env,sql}=setup();
  configureWorkspace(env);
  const traffic=async(url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer '+token);
    return Response.json(url.includes('/visits')?{
      fields:['period','views','visitors'],data:[['2026-12-14',20,8]],
    }:{days:{}});
  };
  const path='/api/statistics/setup';
  const refused=await handleStudioRequest(request(path,'POST',{token}),env,editor,{
    fetchImpl:async()=>new Response(null,{status:403}),
  });
  assert.equal(refused.status,503);
  assert.equal(sql.prepare('SELECT COUNT(*) AS count FROM studio_connections').get().count,0);
  const connected=await handleStudioRequest(request(path,'POST',{token}),env,editor,{fetchImpl:traffic});
  assert.equal(connected.status,200,await connected.clone().text());
  const stored=sql.prepare('SELECT user_id,encrypted_token FROM studio_connections').get();
  assert.equal(stored.user_id,'wordpress-stats:owner');
  assert.equal(await decryptToken(stored.encrypted_token,env),token);
  const stats=await handleStudioRequest(request('/api/statistics/traffic'),env,user,{fetchImpl:traffic});
  assert.equal(stats.status,200);
  assert.deepEqual((await stats.json()).weeks,[{date:'2026-12-14',views:20,visitors:8}]);
});

test('D1 failure after publication recovers the WordPress ID and persists the actual slug separately', async () => {
  const { env, sql } = setup();
  const credential = {type:'application-password',username:'studio.owner',password:'fixture-password-1234'};
  const secret = await encryptToken(JSON.stringify(credential), env);
  sql.prepare('INSERT INTO studio_connections VALUES (?,?,?)').run('wordpress:' + user.userId, secret, 'now');
  const dossier = {...emptyState().dossier,title:'Le cèdre',sourceText:'Le cèdre est un symbole du Liban.'};
  const state = markReady(createProposal(saveDossier(emptyState(),dossier)));
  sql.prepare('INSERT INTO studio_sessions VALUES (?,?,?,?)').run(user.userId,JSON.stringify(state),1,'now');

  const prepare = env.DB.prepare;
  let failWrite = true;
  env.DB.prepare = (query) => {
    if (failWrite && query.startsWith('INSERT INTO studio_wordpress_publications')) {
      failWrite = false;
      return {bind: () => ({run: async () => { throw new Error('D1 write interrupted'); }})};
    }
    return prepare(query);
  };
  let key;
  let published = false;
  const fetchImpl = async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/publication-reservations')) {
      const proposed = JSON.parse(init.body).key;
      if (key) assert.equal(proposed,key);
      else key = proposed;
      return Response.json({
        id:71,status:published?'publish':'draft',
        slug:published?'le-cedre-2':'hl-studio-reservation-'+key,slug_base:'le-cedre',
      });
    }
    if (init.method === 'GET') return Response.json([]);
    assert.equal(url.pathname, '/wp-json/wp/v2/posts/71');
    const data = JSON.parse(init.body);
    assert.equal(data.slug, published ? undefined : 'le-cedre');
    published = true;
    return Response.json({id:71,status:'publish',slug:'le-cedre-2',link:'https://heritage-libanais.fr/le-cedre-2/'});
  };
  const publish = () => handleStudioRequest(request('/api/publication/publish','POST',{revision:1,reviewer:'Équipe Studio'}),env,user,{fetchImpl});
  assert.equal((await publish()).status, 502);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM studio_wordpress_publications').get().n, 0);
  const retry = await publish();
  assert.equal(retry.status,200);
  const {state: saved, post} = await retry.json();
  assert.equal(post.id,71);
  assert.equal(saved.draft.wordpressPublicSlug,'le-cedre-2');
  const row = sql.prepare('SELECT slug, public_slug, post_id, reserved FROM studio_wordpress_publications').get();
  assert.equal(row.slug,'studio-'+key.slice(0,24));
  assert.equal(row.public_slug,'le-cedre-2');
  assert.equal(row.post_id,71);
  assert.equal(row.reserved,1);
});

test('Studio bug reports are private, authenticated and created only once per submission', async () => {
  const {env}=setup();
  configureWorkspace(env);
  env.STUDIO_BUG_REPORTS_TOKEN='test-repository-token';
  const input={summary:'Aperçu bloqué',description:'Reproduction de test',context:'Code : job_not_found',extra:'do not send'};
  const calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,options});
    if (!options.method) return Response.json({private:true,full_name:'Giovangigli/heritage-libanais-wordpress'});
    assert.equal(options.method,'POST');
    assert.equal(options.headers.Authorization,'Bearer test-repository-token');
    const body=JSON.parse(options.body);
    assert.equal(body.title,'[Bug Studio] Aperçu bloqué');
    assert.match(body.body,/job_not_found/);
    assert.doesNotMatch(body.body,/do not send|test-repository-token|editor@example.org/);
    return Response.json({number:123,html_url:'https://example.invalid/'},{status:201});
  };
  const denied=await handleStudioRequest(request('/api/bug-reports','POST',input),env,null,{fetchImpl});
  assert.equal(denied.status,401);
  const wrongOrigin=await handleStudioRequest(request('/api/bug-reports','POST',input,{origin:'https://other.example'}),env,editor,{fetchImpl});
  assert.equal(wrongOrigin.status,403);
  const invalid=await handleStudioRequest(request('/api/bug-reports','POST',{summary:'',description:'x'}),env,editor,{fetchImpl});
  assert.equal(invalid.status,400);
  assert.equal(calls.length,0);
  const status=await handleStudioRequest(request('/api/bug-reports'),env,editor,{fetchImpl});
  assert.deepEqual(await status.json(),{available:true});
  assert.equal(calls.length,0);
  const created=await handleStudioRequest(request('/api/bug-reports','POST',input),env,editor,{fetchImpl});
  assert.equal(created.status,201);
  assert.deepEqual(await created.json(),{number:123,url:'https://github.com/Giovangigli/heritage-libanais-wordpress/issues/123'});
  assert.equal(calls.length,2);
});

test('Studio bug reporting refuses to write to a public or inaccessible repository', async () => {
  const {env}=setup();
  configureWorkspace(env);
  env.STUDIO_BUG_REPORTS_TOKEN='test-token';
  const input={summary:'Test',description:'Problème simulé'};
  let calls=0;
  const fetchImpl=async()=>{calls++;return Response.json({private:false,full_name:'Giovangigli/heritage-libanais-wordpress'});};
  const rejected=await handleStudioRequest(request('/api/bug-reports','POST',input),env,user,{fetchImpl});
  assert.equal(rejected.status,503);
  assert.equal(calls,1);
  delete env.STUDIO_BUG_REPORTS_TOKEN;
  const missing=await handleStudioRequest(request('/api/bug-reports','POST',input),env,user,{fetchImpl});
  assert.equal(missing.status,503);
  assert.equal(calls,1);
});
