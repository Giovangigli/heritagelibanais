import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUSES, createProposal, dossierGaps, emptyState, markReady, publicationTextIssue, saveDossier, separateDossiers, validate, workflowStepIndex,
} from '../public/private-studio/studio-model.mjs';
import { compositionToLegacy, ensureComposition, editCompositionCard } from '../public/private-studio/composition-v2.mjs';

const propose = (dossier) => createProposal(saveDossier(emptyState(), dossier));

test('a story can be validated without entering separate sources or facts', () => {
  const dossier = { ...emptyState().dossier, title: 'La côte du Liban', sourceText: 'Le rivage ouvre sur la mer.' };
  const reviewed = validate(markReady(propose(dossier)), 'Éditeur');
  assert.equal(reviewed.status, 'Carte site en brouillon');
  assert.equal(reviewed.draft.sources, '');
  assert.equal(reviewed.draft.facts, '');
});

test('a story uses the first nonblank text block as its summary, including in an older saved draft', () => {
  const dossier = { ...emptyState().dossier, title: 'La côte du Liban', sourceText: 'Une introduction.\n\nLe rivage ouvre sur la mer.' };
  const original = propose(dossier).proposals[0];
  const comp = ensureComposition(original.output, dossier);
  comp.textes.find(block => block.role === 'corps').texte = '  ';
  const output = compositionToLegacy(comp);
  assert.equal(output.summary, 'Le rivage ouvre sur la mer.');

  // Earlier versions stored an empty summary even though the next card contained text.
  const state = createProposal(saveDossier(emptyState(), dossier), { ...output, summary: '' });
  assert.equal(publicationTextIssue(state.proposals[0]), '');
  const validated = validate(state, 'Éditeur');
  assert.equal(validated.proposals[0].output.summary, output.summary);
  assert.equal(validated.draft.summary, output.summary);
  assert.equal(state.proposals[0].output.summary, '');
});

test('publication identifies the actual cover title or text missing from the preview', () => {
  const dossier = { ...emptyState().dossier, title: 'La côte du Liban', sourceText: 'Le rivage ouvre sur la mer.' };
  const original = propose(dossier).proposals[0];
  const comp = ensureComposition(original.output, dossier);
  const noTitle = editCompositionCard(comp, comp.cartes[0].id, { title: '' });
  const noBody = editCompositionCard(comp, comp.cartes[1].id, { body: '  ' });
  for (const [composition, message] of [[noTitle, /carte 1.*Titre/], [noBody, /après la couverture.*Texte/]]) {
    const state = createProposal(saveDossier(emptyState(), dossier), compositionToLegacy(composition));
    assert.match(publicationTextIssue(state.proposals[0]), message);
    assert.throws(() => validate(state, 'Éditeur'), message);
    // A draft marked ready by an earlier release also needs this validation.
    assert.throws(() => validate({ ...state, status: 'Prêt à valider' }, 'Éditeur'), message);
  }
});

test('legacy mixed drafts keep their story and event proposals in separate workspaces',()=>{
  const story={...emptyState().dossier,title:'Premier récit',sourceText:'Texte du récit.'};
  const event={...emptyState('evenement').dossier,title:'Rencontre',sourceText:'Programme.'};
  const previous=propose(story);
  const mixed=createProposal(saveDossier(previous,event));
  const separated=separateDossiers(mixed);
  assert.deepEqual(separated.proposals,[mixed.proposals[1]]);
  assert.deepEqual(separated.otherDossier.proposals,previous.proposals);
  assert.deepEqual(separated.otherDossier.dossier,story);
  assert.equal(separateDossiers(separated),separated);
  assert.equal(createProposal(saveDossier(separated,event)).proposals.at(-1).number,3);
});

test('a changed event input requires a refreshed preview before validation',()=>{
  const dossier={...emptyState('evenement').dossier,title:'Rencontre',sourceText:'Programme.',eventIcon:'cedar'};
  Object.assign(dossier.event,{startDate:'2026-12-10',startTime:'18:00',venue:'Salle fictive'});
  const output={title:dossier.title,summary:dossier.sourceText,contentType:'evenement',siteEvent:true,event:dossier.event};
  const state=createProposal(saveDossier(emptyState('evenement'),dossier),output);
  assert.equal(validate(state,'Éditeur').draft.title,'Rencontre');
  state.dossier.eventIcon='book';
  assert.throws(()=>validate(state,'Éditeur'),/Actualisez l’aperçu/);
});

test('changing only photo credit and rights does not require regenerating the event preview',()=>{
  const start=emptyState('evenement');
  const event={...start.dossier.event,startDate:'2026-12-10',startTime:'18:00',venue:'Salle'};
  const dossier={...start.dossier,title:'Rencontre',sourceText:'Programme.',event,mediaMode:'photos',
    eventVisualMode:'photo',eventImageId:'a',media:[{id:'a',name:'visuel.png'}]};
  const state=createProposal(saveDossier(start,dossier),{title:dossier.title,summary:dossier.sourceText,contentType:'evenement',siteEvent:true,event});
  Object.assign(state.dossier.media[0],{credit:'Photographe',rights:'confirmés',rightsEvidence:'Licence de recette'});
  assert.equal(validate(state,'Éditeur').draft.title,'Rencontre');
  state.dossier.media[0].id='b';
  assert.throws(()=>validate(state,'Éditeur'),/Actualisez l’aperçu/);
});

test('an event still requires the date, start time and place, and photo mode requires a photo', () => {
  const dossier = { ...emptyState().dossier, contentType: 'evenement', title: 'Une rencontre' };
  assert.deepEqual(dossierGaps(dossier), ['évènement : date', 'évènement : horaire', 'évènement : lieu ou accès en ligne']);
  assert.throws(() => markReady(propose(dossier)), /date.*horaire.*lieu/);
  const withDetails = {
    ...dossier, event: { ...dossier.event, startDate: '15 novembre 2026', startTime: '18 h', venue: 'Beyrouth' },
  };
  assert.equal(validate(markReady(propose(withDetails)), 'Éditeur').status, 'Carte site en brouillon');
  assert.throws(() => markReady(propose({ ...withDetails, mediaMode: 'photos' })), /une photo/);
});

test('saved statuses map to four workflow steps', () => {
  assert.deepEqual(STATUSES.map(workflowStepIndex), [0, 0, 1, 1, 2, 2, 3, 3, 3, 3]);
  assert.equal(workflowStepIndex(undefined), 0);
});

test('event publishing keeps only the selected image without removing images from the working dossier',async()=>{
  const {publicationMedia}=await import('../public/private-studio/studio-model.mjs');
  const dossier={contentType:'evenement',mediaMode:'photos',media:[{id:'a'},{id:'b'}],eventImageId:'b'};
  assert.deepEqual(publicationMedia(dossier).map(item=>item.id),['b']);
  assert.deepEqual(publicationMedia({...dossier,eventImageId:null}),[]);
  assert.deepEqual(publicationMedia({...dossier,eventIcon:'13-oud',eventVisualMode:'photo'}).map(item=>item.id),['b']);
  assert.deepEqual(publicationMedia({...dossier,eventIcon:'cedar',eventVisualMode:'cedar'}),[]);
  assert.deepEqual(publicationMedia({...dossier,contentType:'recit'}).map(item=>item.id),['a','b']);
  assert.equal(dossier.media.length,2);
});


test('approved heritage pictograms preserve stable keys and both variants', async () => {
  const {EVENT_ICONS,eventIcon}=await import('../public/private-studio/studio-model.mjs');
  const {eventIconPreviewUrl}=await import('../public/private-studio/studio-event-page.mjs');
  const {access}=await import('node:fs/promises');
  const keys=Object.keys(EVENT_ICONS).filter(key=>/^\d{2}-/.test(key));
  assert.equal(keys.length,29);
  for(const key of keys){
    assert.equal(eventIcon({eventIcon:key}),key);
    assert.match(eventIconPreviewUrl(key),new RegExp('/pictogrammes/clair/'+key+'\\.svg$'));
    for(const variant of ['clair','sombre']) await access(new URL('../public/dist/assets/pictogrammes/'+variant+'/'+key+'.svg',import.meta.url));
  }
  assert.equal(eventIcon({eventIcon:'cedar'}),'cedar');
  assert.match(eventIconPreviewUrl('cedar'),/pictogram-cedar\.svg$/);
});

test('failed composition preserves diagnostic ticket and launch failure without resending the dossier', async () => {
  const {requestStudioComposition}=await import('../public/private-studio/studio-model.mjs');
  const ticket='12345678-1234-1234-1234-123456789012';
  let clock=0;
  const commands=[];
  const fetchImpl=async(_url,options)=>{
    const {transport}=JSON.parse(options.body);
    commands.push(transport);
    return transport.action==='start'
      ? Response.json({error:'indisponible'},{status:502})
      : Response.json({code:'job_not_found',error:'Demande introuvable'},{status:502});
  };
  await assert.rejects(requestStudioComposition({photos:[]},{ticket,fetchImpl,now:()=>clock,sleep:async duration=>{clock+=duration;}}), error=>{
    assert.equal(error.message,'Demande introuvable');
    assert.equal(error.diagnostic.ticket,ticket);
    assert.equal(error.diagnostic.action,'poll');
    assert.equal(error.diagnostic.code,'job_not_found');
    assert.equal(error.diagnostic.startFailure.status,502);
    return true;
  });
  assert.equal(commands.filter(command=>command.action==='start').length,1);
  assert(commands.every(command=>command.ticket===ticket));
});
