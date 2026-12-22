import {DEFAULT_FLOW_RULES,FLOW_FIELDS,publicationFlow,validateFlowRules} from './mailing-flows.mjs';
import {listEventRegistrations} from './event-registrations.mjs';
import {fetchPublishedContent} from './mailing-content.mjs';
import {composeMail,renderAutomationPreview,renderRegistrationTemplate,EVENT_MAILS} from './brevo-email.mjs';

const BREVO='https://api.brevo.com/v3';
const ORGANIZATION='6ae79b0ecddd8ac19c05da12';
const NEWSLETTER_LIST=3;
const MAILING_FOLDER=1;
const FREE_PLAN={type:'free',dayCap:250,maxAudience:400,reserve:50};
const TRANSACTIONAL_BATCH_LIMIT=1000;
const MAX_EXTERNAL_REGISTRATIONS=2000;
const emailKey=email=>email.trim().toLowerCase();
const failure=(message,status=400,details={})=>Object.assign(new Error(message),{status,...details});
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});

async function brevo(key,path,{method='GET',body,fetchImpl=fetch}={}){
  const response=await fetchImpl(BREVO+path,{method,cache:'no-store',headers:{'api-key':key,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(16000)});
  const text=await response.text();let value=null;try{value=JSON.parse(text);}catch{}
  if(!response.ok)throw failure(response.status===401||response.status===403?'La connexion Brevo ne permet pas cette action.':response.status===402?'Le quota d’envoi Brevo est insuffisant.':`Brevo a refusé l’opération (${response.status}).`,response.status===401||response.status===403?403:502,{providerStatus:response.status});
  return value;
}

async function storedKey(db,env,userId,decryptToken){
  const row=await db.prepare('SELECT encrypted_token FROM studio_connections WHERE user_id = ?').bind('brevo:'+userId).first();
  return row?decryptToken(row.encrypted_token,env):null;
}
async function expectedAccount(key,fetchImpl){
  const account=await brevo(key,'/account',{fetchImpl});
  if(typeof account?.organization_id!=='string')throw failure('Le compte Brevo ne peut pas être vérifié.',502);
  if(account.organization_id!==ORGANIZATION)throw failure('Cette clé appartient à un autre compte Brevo.',403,{reason:'account_mismatch'});
  return account;
}
async function verifyNewsletterList(key,fetchImpl){
  const missing=()=>failure('La liste newsletter est introuvable pour cette clé.',403,{reason:'list_missing'});
  try{
    const list=await brevo(key,`/contacts/lists/${NEWSLETTER_LIST}`,{fetchImpl});
    if(!Number.isSafeInteger(list?.id))throw failure('La liste Brevo ne peut pas être vérifiée.',502);
    if(list.id!==NEWSLETTER_LIST)throw missing();
  }catch(error){
    if(error.providerStatus===404)throw missing();
    throw error;
  }
}
function planBoundary(value){
  if (value === undefined || value === null || value === '') return null;
  const number=Number(value);
  return Number.isFinite(number) ? (number < 1e12 ? number*1000 : number) : Date.parse(value);
}

function campaignQuota(account, now=Date.now()){
  const plans=Array.isArray(account?.plan) ? account.plan : [];
  const eligible=plans.flatMap(plan=>{
    if (!plan || !['free','subscription','payAsYouGo'].includes(plan.type) || plan.creditsType!=='sendLimit' ||
        plan.credits===null || !['number','string'].includes(typeof plan.credits) || String(plan.credits).trim()==='') return [];
    const start=planBoundary(plan.startDate), end=planBoundary(plan.endDate);
    const remaining=Number(plan.credits);
    if (!Number.isSafeInteger(remaining) || remaining<0 || (start!==null && !(start<=now)) ||
        (end!==null && !(end>now))) return [];
    return [{type:plan.type,remaining}];
  });
  const paid=eligible.filter(plan=>plan.type!=='free').sort((a,b)=>b.remaining-a.remaining)[0];
  if (paid) return {...paid,dayCap:null,maxAudience:paid.remaining,reserve:0};
  const free=eligible.find(plan=>plan.type==='free');
  return free ? {...FREE_PLAN,remaining:free.remaining} : null;
}
async function listContacts(key,listId,fetchImpl){
  const contacts=[];
  for(let offset=0;offset<=2000;offset+=500){
    const page=await brevo(key,`/contacts/lists/${listId}/contacts?limit=500&offset=${offset}`,{fetchImpl});
    if(!Array.isArray(page?.contacts))throw failure('La liste Brevo ne peut pas être vérifiée.',502);
    contacts.push(...page.contacts);
    if(contacts.length>=page.count||page.contacts.length<500)break;
  }
  if(contacts.length>2000)throw failure('La liste dépasse la capacité de vérification du Studio.',409);
  return contacts;
}
async function audience(key,fetchImpl){
  const contacts=await listContacts(key,NEWSLETTER_LIST,fetchImpl);
  const unique=new Map();
  for(const contact of contacts){
    if(!Number.isSafeInteger(contact.id)||!contact.email||contact.emailBlacklisted||contact.listUnsubscribed?.includes(NEWSLETTER_LIST))continue;
    if(contact.attributes?.HL_SIGNUP_SOURCE!=='heritage-libanais.fr/la-lettre'||!contact.attributes?.HL_CONSENT_VERSION)continue;
    unique.set(contact.id,contact);
  }
  return [...unique.values()].sort((a,b)=>a.id-b.id);
}

async function setListMembers(key,listId,action,values,fetchImpl,field='ids'){
  for(let offset=0;offset<values.length;offset+=150){
    const changed=await brevo(key,`/contacts/lists/${listId}/contacts/${action}`,{
      method:'POST',body:{[field]:values.slice(offset,offset+150)},fetchImpl,
    });
    if(changed?.contacts?.failure?.length||changed?.failure?.length)throw failure('Brevo a refusé certains contacts.',502);
  }
}

async function verifyListMembers(key,listId,wanted,fetchImpl){
  const members=await listContacts(key,listId,fetchImpl);
  const actual=new Set(members.map(person=>person.id));
  if(actual.size!==wanted.size||[...actual].some(id=>!wanted.has(id))){
    throw failure('La liste Brevo diffère de l’audience vérifiée.',409);
  }
}

async function findEventList(key,identity,fetchImpl){
  let listId;
  for(let offset=0;;offset+=50){
    const page=await brevo(key,`/contacts/folders/${MAILING_FOLDER}/lists?limit=50&offset=${offset}`,{fetchImpl});
    if(!Array.isArray(page?.lists))throw failure('Les listes Brevo sont indisponibles.',502);
    for(const list of page.lists.filter(list=>typeof list.name==='string'&&list.name.endsWith(' · '+identity))){
      if(listId||!Number.isSafeInteger(list.id)||list.id<=0||list.id===NEWSLETTER_LIST){
        throw failure('La liste des inscrits de cet événement est ambiguë dans Brevo.',409);
      }
      listId=list.id;
    }
    if(offset+page.lists.length>=page.count||page.lists.length<50)return listId;
  }
}

async function syncEventList(key,post,registrations,{db,workspaceUserId,fetchImpl}){
  const postId=post.id;
  const now=Date.now(),lockedUntil=now+900000;
  const row=await db.prepare(`
    INSERT INTO studio_brevo_event_lists (workspace_id,event_post_id,locked_until) VALUES (?,?,?)
    ON CONFLICT (workspace_id,event_post_id) DO UPDATE SET locked_until=excluded.locked_until
    WHERE studio_brevo_event_lists.locked_until <= ?
    RETURNING list_id, import_process_id, import_audience_hash
  `).bind(workspaceUserId,postId,lockedUntil,now).first();
  if(!row)throw failure('La liste Brevo de cet événement est déjà en cours de mise à jour.',409);
  try{
    const identity=`Événement ${postId} · ${(await hash(workspaceUserId)).slice(0,16)}`;
    const name=`Inscrits · ${post.title.slice(0,70)} · ${identity}`;
    let listId=row.list_id;
    if(listId){
      try{
        const list=await brevo(key,`/contacts/lists/${listId}`,{fetchImpl});
        if(list?.id!==listId||typeof list.name!=='string'||!list.name.endsWith(' · '+identity)){
          throw failure('La liste Brevo de cet événement a changé.',409);
        }
        if(list.name!==name)await brevo(key,`/contacts/lists/${listId}`,{method:'PUT',body:{name},fetchImpl});
      }catch(error){
        if(error.providerStatus!==404)throw error;
        listId=null;
      }
    }
    if(!listId){
      listId=await findEventList(key,identity,fetchImpl);
      if(!listId){
        const list=await brevo(key,'/contacts/lists',{method:'POST',body:{name,folderId:MAILING_FOLDER},fetchImpl});
        listId=list?.id;
        if(!Number.isSafeInteger(listId)||listId<=0||listId===NEWSLETTER_LIST)throw failure('La liste des inscrits Brevo n’a pas été créée.',502);
      }
      else await brevo(key,`/contacts/lists/${listId}`,{method:'PUT',body:{name},fetchImpl});
      await db.prepare('UPDATE studio_brevo_event_lists SET list_id = ? WHERE workspace_id = ? AND event_post_id = ? AND locked_until = ?')
        .bind(listId,workspaceUserId,postId,lockedUntil).run();
    }
    const saveImport=(processId,audienceHash)=>db.prepare(`UPDATE studio_brevo_event_lists
      SET import_process_id = ?, import_audience_hash = ? WHERE workspace_id = ? AND event_post_id = ? AND locked_until = ?`)
      .bind(processId,audienceHash,workspaceUserId,postId,lockedUntil).run();
    const audienceHash=await hash(registrations);
    if(listId!==row.list_id&&row.import_process_id){
      await saveImport(null,null);
      row.import_process_id=null;
    }
    let completed=false;
    if(row.import_process_id){
      const process=await brevo(key,`/processes/${row.import_process_id}`,{fetchImpl});
      if(['queued','in_process','processing'].includes(process?.status))return {listId,name,count:registrations.length,pending:true};
      if(!['completed','failed','cancelled'].includes(process?.status))throw failure('Brevo n’a pas confirmé l’état de l’import.',502);
      completed=process.status==='completed'&&row.import_audience_hash===audienceHash;
      if(process.status!=='completed'){
        await saveImport(null,null);
        throw failure('L’import Brevo a échoué. Relancez la synchronisation.',502);
      }
    }
    const wanted=new Set(registrations);
    const current=await listContacts(key,listId,fetchImpl);
    if(current.some(person=>!Number.isSafeInteger(person.id)||typeof person.email!=='string')){
      throw failure('La composition de la liste Brevo ne peut pas être vérifiée.',502);
    }
    const currentEmails=new Set(current.map(person=>emailKey(person.email)));
    const missing=registrations.filter(email=>!currentEmails.has(email));
    const remove=current.filter(person=>!wanted.has(emailKey(person.email))).map(person=>person.id);
    await setListMembers(key,listId,'remove',remove,fetchImpl);
    if(missing.length&&!completed){
      const imported=await brevo(key,'/contacts/import',{method:'POST',body:{
        jsonBody:missing.map(email=>({email})),listIds:[listId],updateExistingContacts:false,disableNotification:true,
      },fetchImpl});
      if(!Number.isSafeInteger(imported?.processId)||imported.processId<=0)throw failure('Brevo n’a pas confirmé le lancement de l’import.',502);
      await saveImport(imported.processId,audienceHash);
      return {listId,name,count:registrations.length,pending:true};
    }
    // The import can skip existing Brevo contacts. Link those contacts without updating their preferences.
    await setListMembers(key,listId,'add',missing,fetchImpl,'emails');
    if(missing.length||remove.length){
      const members=await listContacts(key,listId,fetchImpl);
      const actual=new Set(members.map(person=>emailKey(person.email)));
      if(actual.size!==wanted.size||[...actual].some(email=>!wanted.has(email))){
        throw failure('La liste des inscrits Brevo n’a pas pu être vérifiée. Relancez la synchronisation.',409);
      }
    }
    if(row.import_process_id)await saveImport(null,null);
    return {listId,name,count:wanted.size,pending:false};
  }finally{
    await db.prepare('UPDATE studio_brevo_event_lists SET locked_until = 0 WHERE workspace_id = ? AND event_post_id = ? AND locked_until = ?')
      .bind(workspaceUserId,postId,lockedUntil).run();
  }
}
async function publicSender(key,fetchImpl,configuredEmail){
  let domain;
  try{domain=await brevo(key,'/senders/domains/heritage-libanais.fr',{fetchImpl});}
  catch(error){if(error.providerStatus===404)return null;throw error;}
  if(typeof domain?.verified!=='boolean'||typeof domain?.authenticated!=='boolean')throw failure('Le domaine d’expédition Brevo ne peut pas être vérifié.',502);
  if(domain?.verified!==true||domain?.authenticated!==true)return null;
  const senders=await brevo(key,'/senders',{fetchImpl});
  if(!Array.isArray(senders?.senders))throw failure('Les expéditeurs Brevo ne peuvent pas être vérifiés.',502);
  return senders.senders.find(sender=>sender.active===true&&Number.isSafeInteger(sender.id)&&(
    configuredEmail?String(sender.email||'').toLowerCase()===configuredEmail.toLowerCase():String(sender.email||'').toLowerCase().endsWith('@heritage-libanais.fr')
  ))||null;
}
function offsetForParis(utcDate){
  const tz=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Paris',timeZoneName:'shortOffset'}).formatToParts(utcDate).find(x=>x.type==='timeZoneName')?.value||'GMT+1';
  const m=tz.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  return m?(m[1]==='-'?-1:1)*(Number(m[2])*60+Number(m[3]||0)):60;
}
export function nextParisMorning(daysFromToday,now=new Date()){
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const get=type=>Number(parts.find(p=>p.type===type)?.value);
  const rough=new Date(Date.UTC(get('year'),get('month')-1,get('day')+daysFromToday,10));
  return new Date(rough.getTime()-offsetForParis(rough)*60000).toISOString();
}
const parisDay=new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris'});
function approvalDate(draft,input,now=new Date()){
  const date=draft.flow?.date||(!draft.flow?input.approvalDay:null);
  if(date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date))throw failure('Choisissez une date valide.');
  if(date){
    const utc=new Date(date+'T10:00:00Z');
    return new Date(utc.getTime()-offsetForParis(utc)*60000).toISOString();
  }
  const today=nextParisMorning(0,now);
  return Date.parse(today)>now.getTime()?today:nextParisMorning(1,now);
}
function approvalProblem(draft,input,at,now=new Date()){
  if(draft.kind!=='newsletter'&&draft.post.registrationSource==='external')return 'La liste externe ne peut pas être actualisée automatiquement. Envoyez cet e-mail manuellement le jour prévu.';
  if(draft.flow?.registrationsOpen&&input.registrationsOpen!==true)return 'Confirmez que les inscriptions sont ouvertes et que des places sont disponibles.';
  if(Date.parse(at)<=now.getTime())return 'L’heure prévue est passée. Déplacez cet envoi dans le calendrier.';
  const eventAt=draft.flow?.eventAt??draft.post.eventDate;
  if(eventAt&&draft.purpose!=='thanks'&&Date.parse(at)>=Date.parse(eventAt)-(draft.flow?.minimumHours??0)*3600000)return 'La date prévue est hors de la fenêtre d’envoi de l’événement.';
  return null;
}
async function approvalHash(draft,at){
  return hash({postId:draft.post.id,registrationSource:draft.post.registrationSource,email:draft.email,purpose:draft.purpose,kind:draft.kind,flowId:draft.flow?.id,eventAt:draft.flow?.eventAt,revision:draft.flow?.revision,manualDate:draft.flow?.manualDate,at});
}

async function resolvedEmail(input,fetchImpl,flow,publication){
  if(!Number.isSafeInteger(input?.postId))throw failure('Choisissez une publication.');
  if(input.intro!==undefined&&(typeof input.intro!=='string'||input.intro.trim().length<20||input.intro.length>1200))throw failure('L’introduction doit contenir de 20 à 1 200 caractères.');
  if(input.subject!==undefined&&(typeof input.subject!=='string'||input.subject.trim().length<5||input.subject.length>160))throw failure('L’objet doit contenir de 5 à 160 caractères.');
  if(input.previewText!==undefined&&(typeof input.previewText!=='string'||input.previewText.trim().length<5||input.previewText.length>220))throw failure('Le texte d’aperçu doit contenir de 5 à 220 caractères.');
  const post=publication??(await fetchPublishedContent(fetchImpl,{includePastEvents:true})).find(item=>item.id===input.postId);
  if(!post)throw failure('Cette publication n’est pas disponible pour un envoi.');
  const purpose=flow?.purpose??(input.purpose||'announcement');
  const isEvent=post.type==='evenement';
  if(typeof purpose!=='string'||!Object.hasOwn(EVENT_MAILS,purpose)||(!isEvent&&purpose!=='announcement'))throw failure('Ce modèle est réservé aux événements.');
  if(post.past&&purpose!=='thanks')throw failure('Seul le remerciement est disponible pour un événement passé.');
  const model=EVENT_MAILS[purpose];
  const kind=flow?.audience??input.audience??(isEvent?model.audience:'newsletter');
  if(purpose==='rescheduled'&&!flow)throw failure('Préparez le changement de date depuis le calendrier.');
  const canNarrow=isEvent&&post.registrationSource!=='none'&&model.audience==='newsletter';
  if(kind!==(isEvent?model.audience:'newsletter')&&!(canNarrow&&kind==='newsletter_unregistered')){
    throw failure('Ces destinataires sont incompatibles avec le modèle choisi.');
  }
  if(kind!=='newsletter'&&post.registrationSource==='none')throw failure('Cet événement ne propose pas d’inscription.');
  const {email,intro}=composeMail(purpose==='thanks'?{...post,past:true}:post,input,flow);
  return {post,email,purpose,intro,kind,flow};
}

async function registrationPage(post,afterEmail,{db,workspaceUserId,listWordPressRegistrations}){
  if(post.registrationSource==='wordpress'){
    if(!listWordPressRegistrations)throw failure('La liste des inscrits WordPress est indisponible.',503);
    return listWordPressRegistrations(post.id,afterEmail);
  }
  return listEventRegistrations(db,{workspaceId:workspaceUserId,eventPostId:post.id,afterEmail,limit:500});
}

// Count in the canonical event store; do not infer attendance from a Brevo mailing list.
async function registrationCount(post,{db,workspaceUserId,listWordPressRegistrations}){
  if(post.registrationSource==='studio'){
    const row=await db.prepare(
      'SELECT COUNT(*) AS total FROM studio_event_registrations WHERE workspace_id = ? AND event_post_id = ?'
    ).bind(workspaceUserId,post.id).first();
    return Number(row?.total??0);
  }
  let count=0,afterEmail='';
  for(;;){
    const rows=await registrationPage(post,afterEmail,{db,workspaceUserId,listWordPressRegistrations});
    count+=rows.length;
    if(rows.length<500)return count;
    const cursor=rows.at(-1)?.email;
    if(typeof cursor!=='string'||cursor<=afterEmail)throw failure('Pagination des inscriptions invalide.',502);
    afterEmail=cursor;
  }
}

async function eventEmails(post,input,options){
  if(post.registrationSource==='external'){
    const rows=input.externalRegistrations;
    if(rows===undefined)return null;
    if(!Array.isArray(rows)||rows.length>MAX_EXTERNAL_REGISTRATIONS||
        rows.some(email=>typeof email!=='string'||email.length>254||!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(email.trim()))){
      throw failure('Collez jusqu’à 2 000 adresses e-mail valides, une par ligne.');
    }
    return [...new Set(rows.map(emailKey))].sort();
  }
  if(post.registrationSource==='none')throw failure('Cet événement ne propose pas d’inscription.');
  const emails=[];
  let afterEmail='';
  for(;;){
    const rows=await registrationPage(post,afterEmail,options);
    emails.push(...rows.map(row=>emailKey(row.email)));
    if(rows.length<500)return [...new Set(emails)].sort();
    afterEmail=rows.at(-1).email;
  }
}

async function mailingAudience({post,kind},input,{db,workspaceUserId,connectionKey,fetchImpl,listWordPressRegistrations,account}){
  let registrations=null;
  if(kind!=='newsletter'){
    registrations=await eventEmails(post,input,{db,workspaceUserId,listWordPressRegistrations});
    if(registrations===null)return {people:null,registeredCount:null,problem:'Renseignez la liste complète des inscrits pour vérifier cet envoi.'};
  }
  const registeredCount=registrations?.length??null;
  if(kind==='event_registrants')return {people:registrations.map(email=>({email})),registeredCount};
  const key=await connectionKey();
  if(!key)return {people:null,registeredCount,problem:'Connectez Brevo pour vérifier les destinataires.'};
  const currentAccount=account || await expectedAccount(key,fetchImpl);
  await verifyNewsletterList(key,fetchImpl);
  const subscribers=await audience(key,fetchImpl);
  const registered=new Set(registrations);
  const excluded=subscribers.filter(person=>registered.has(emailKey(person.email)));
  return {people:subscribers.filter(person=>!registered.has(emailKey(person.email))),excluded,registeredCount,quota:campaignQuota(currentAccount)};
}

function audienceProblem({post,purpose,kind,flow},{people,problem},quota,approvedImmediate=false){
  if(problem)return problem;
  if(!people.length)return kind==='event_registrants'?'Aucune inscription pour cet événement.':'Aucun abonné éligible pour cet envoi.';
  const immediate=approvedImmediate||Boolean(flow)||kind==='newsletter_unregistered';
  if(quota && people.length>quota.maxAudience){
    return `Le forfait Brevo couvre au maximum ${quota.maxAudience} destinataires pour cet envoi.`;
  }
  if(immediate && quota){
    const limit=Math.min(quota.dayCap??Infinity,quota.remaining-quota.reserve);
    if(people.length>limit)return quota.reserve
      ? 'Le quota Brevo restant ne couvre pas cet envoi après la réserve de 50 e-mails.'
      : 'Le quota Brevo restant ne couvre pas cet envoi.';
  }
  if(flow||approvedImmediate)return null;
  if(kind==='newsletter_unregistered')return Date.parse(post.eventDate)>Date.now()?null:'Cet événement a déjà commencé.';
  const days=quota?.dayCap ? Math.ceil(people.length/quota.dayCap) : 1;
  if(post.type==='evenement'&&purpose!=='thanks'&&Date.parse(post.eventDate)<=Date.parse(nextParisMorning(days))){
    return 'L’envoi ne peut pas atteindre tous les destinataires avant l’événement.';
  }
  return null;
}

async function scheduleMailingBatches({people,quota,eventNotice,immediate,db,workspaceUserId,time,post,purpose}){
  if (immediate || !quota.dayCap) {
    const size=eventNotice ? (quota.dayCap ?? TRANSACTIONAL_BATCH_LIMIT) : people.length;
    const batches=[];
    for (let offset=0;offset<people.length;offset+=size) {
      batches.push({
        recipients:people.slice(offset,offset+size),
        scheduledAt:immediate ? null : nextParisMorning(1,time),
      });
    }
    return batches;
  }

  const usage=await db.prepare(`
    SELECT json_extract(batch.value,'$.scheduledAt') AS scheduled_at,
           SUM(json_extract(batch.value,'$.count')) AS used
    FROM studio_mailing_jobs AS job, json_each(job.state_json,'$.batches') AS batch
    WHERE job.user_id = ? AND json_extract(job.state_json,'$.status') <> 'not_sent'
      AND json_extract(batch.value,'$.scheduledAt') >= ?
    GROUP BY scheduled_at`
  ).bind(workspaceUserId,time.toISOString()).all();
  const byDay=new Map((usage.results||[]).map(row=>[row.scheduled_at,Number(row.used)]));
  const deadline=post.type==='evenement'&&purpose!=='thanks' ? Date.parse(post.eventDate) : Infinity;
  const batches=[];
  for (let offset=0, day=1; offset<people.length; day++) {
    const scheduledAt=nextParisMorning(day,time);
    if (Date.parse(scheduledAt)>=deadline) throw failure('Le quota restant avant l’événement ne couvre pas tous les destinataires.',409);
    const available=quota.dayCap-(byDay.get(scheduledAt)||0);
    if (available<=0) continue;
    const recipients=people.slice(offset,offset+available);
    batches.push({recipients,scheduledAt});
    offset+=recipients.length;
  }
  return batches;
}

function mailingHash({post,email,purpose,kind,flow},people){
  return hash({postId:post.id,registrationSource:post.registrationSource,email,purpose,kind,...(flow?{flow}:{}),recipients:people?.map(person=>kind==='event_registrants'?person.email:[person.id,emailKey(person.email)])??null});
}

async function hash(value){const bytes=new TextEncoder().encode(JSON.stringify(value));return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');}
async function saveJob(db,job){await db.prepare('UPDATE studio_mailing_jobs SET state_json = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(job),new Date().toISOString(),job.id).run();}

async function cleanupCampaignLists(key, job, fetchImpl) {
  const result={deleted:0,pending:0,retained:0};
  for (const batch of job.batches || []) {
    if (!batch.listName || !batch.campaignName || !Number.isSafeInteger(batch.listId) ||
        batch.listId<1 || batch.listId===NEWSLETTER_LIST || !Number.isSafeInteger(batch.campaignId) || batch.campaignId<1) continue;
    if (batch.listCleanup==='deleted' || batch.listCleanup==='retained') {
      result[batch.listCleanup]++;
      continue;
    }
    try {
      const campaign=await brevo(key,`/emailCampaigns/${batch.campaignId}?excludeHtmlContent=true`,{fetchImpl});
      if (campaign?.status!=='sent') {
        result.pending++;
        continue;
      }
      if (campaign.id!==batch.campaignId || campaign.name!==batch.campaignName ||
          !Array.isArray(campaign.recipients?.lists) || !campaign.recipients.lists.includes(batch.listId)) {
        batch.listCleanup='retained';
        result.retained++;
        continue;
      }
      const listPath=`/contacts/lists/${batch.listId}`;
      try {
        const list=await brevo(key,listPath,{fetchImpl});
        if (list?.id!==batch.listId || list.name!==batch.listName || list.folderId!==MAILING_FOLDER) {
          batch.listCleanup='retained';
          result.retained++;
          continue;
        }
        await brevo(key,listPath,{method:'DELETE',fetchImpl});
      } catch (error) {
        if (error.providerStatus!==404) throw error;
      }
      batch.listCleanup='deleted';
      result.deleted++;
    } catch {
      result.pending++;
    }
  }
  return result;
}

async function flowSettings(db,workspaceId){
  const row=await db.prepare('SELECT rules_json,revision FROM studio_mailing_flow_settings WHERE workspace_id = ?')
    .bind(workspaceId).first();
  return {rules:row?JSON.parse(row.rules_json):DEFAULT_FLOW_RULES,revision:row?.revision??0};
}

async function currentFlow(db,workspaceId,post,ownJobId){
  const [settings,rows,cancellations,dates]=await Promise.all([
    flowSettings(db,workspaceId),
    db.prepare("SELECT state_json FROM studio_mailing_jobs WHERE user_id = ? AND json_extract(state_json, '$.postId') = ? ORDER BY created_at DESC")
      .bind(workspaceId,post.id).all(),
    db.prepare('SELECT step_id FROM studio_mailing_flow_cancellations WHERE workspace_id = ? AND post_id = ?')
      .bind(workspaceId,post.id).all(),
    db.prepare('SELECT step_id,scheduled_day FROM studio_mailing_flow_dates WHERE workspace_id = ? AND post_id = ?')
      .bind(workspaceId,post.id).all(),
  ]);
  return stepsForPost(post,settings,rows.results.map(row=>JSON.parse(row.state_json)).filter(job=>job.id!==ownJobId),cancellations.results,dates.results);
}

function stepsForPost(post,settings,history,cancellations,dates){
  const jobs=history.filter(job=>job.status!=='not_sent');
  const cancelled=new Set(cancellations.map(row=>row.step_id));
  return publicationFlow(post,settings.rules,jobs,Date.now(),new Map(dates.map(row=>[row.step_id,row.scheduled_day]))).map(step=>{
    if(cancelled.has(step.id)&&!['review','submitted'].includes(step.status)){
      return {...step,status:'cancelled',detail:'Retiré du calendrier.',revision:settings.revision};
    }
    return {...step,revision:settings.revision,manualDate:dates.find(row=>row.step_id===step.id)?.scheduled_day??null};
  });
}

async function flowDraft(input,fetchImpl,db,workspaceId,{ownJobId,preview=false}={}){
  if(input.flowStep===undefined)return resolvedEmail(input,fetchImpl);
  if(!Number.isSafeInteger(input.postId)||typeof input.flowStep!=='string')throw failure('Choisissez une étape du calendrier.');
  const post=(await fetchPublishedContent(fetchImpl,{includePastEvents:true})).find(item=>item.id===input.postId);
  if(!post)throw failure('Cette publication n’est plus disponible.',409);
  const step=(await currentFlow(db,workspaceId,post,ownJobId)).find(({id})=>id===input.flowStep);
  if(step?.status==='cancelled')throw failure('Cet e-mail a été annulé dans le calendrier.',409);
  if(step?.status!=='ready'&&!(preview&&step?.status==='upcoming'))throw failure('Cette étape n’est plus disponible pour un envoi. Actualisez le calendrier.',409);
  return resolvedEmail(input,fetchImpl,step,post);
}

function flowConfirmation(draft,input){
  if(draft.flow?.status==='upcoming')return 'Cette étape pourra être envoyée le jour indiqué dans le calendrier.';
  if(draft.flow?.registrationsOpen && input.registrationsOpen!==true) {
    return 'Confirmez que les inscriptions sont ouvertes et que des places sont disponibles.';
  }
  return null;
}

export async function handleMailingRequest(path,request,env,user,{db,bodyJson,encryptToken,decryptToken,fetchImpl=fetch,listWordPressRegistrations,approvedJob,access={
  role:'personal',workspaceUserId:user.userId,canManageConnections:true,canScheduleMailing:true,
}}={}){
  const {role,workspaceUserId,canManageConnections,canScheduleMailing}=access;
  const serverKey=role!=='personal'?env.BREVO_API_KEY?.trim():null;
  const connectionManaged=Boolean(serverKey);
  const connectionKey=()=>serverKey||storedKey(db,env,workspaceUserId,decryptToken);
  if(path==='/api/mailing/newsletter-count'&&request.method==='GET'){
    const key=await connectionKey();
    if(!key)throw failure('La connexion Brevo est indisponible.',503);
    await expectedAccount(key,fetchImpl);
    const list=await brevo(key,`/contacts/lists/${NEWSLETTER_LIST}`,{fetchImpl});
    if(list?.id!==NEWSLETTER_LIST||!Number.isSafeInteger(list.totalSubscribers))throw failure('Le compteur Brevo est indisponible.',502);
    return json({count:list.totalSubscribers});
  }
  if(path==='/api/mailing/content'&&request.method==='GET'){
    const includePastEvents=new URL(request.url).searchParams.get('includePastEvents')==='1';
    const posts=await fetchPublishedContent(fetchImpl,{includePastEvents});
    if(!new URL(request.url).searchParams.has('calendar'))return json({posts});
    const [settings,history,cancellations,dates]=await Promise.all([
      flowSettings(db,workspaceUserId),
      db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE user_id = ? ORDER BY created_at DESC').bind(workspaceUserId).all(),
      db.prepare('SELECT post_id,step_id FROM studio_mailing_flow_cancellations WHERE workspace_id = ?').bind(workspaceUserId).all(),
      db.prepare('SELECT post_id,step_id,scheduled_day FROM studio_mailing_flow_dates WHERE workspace_id = ?').bind(workspaceUserId).all(),
    ]);
    const jobs=history.results.map(row=>JSON.parse(row.state_json));
    const calendar=posts.map(post=>({
      postId:post.id,
      steps:stepsForPost(post,settings,jobs.filter(job=>job.postId===post.id),
        cancellations.results.filter(row=>row.post_id===post.id),dates.results.filter(row=>row.post_id===post.id)),
    }));
    const scheduled=jobs.filter(job=>(['scheduled','submitted','approved','approval_failed'].includes(job.status)||job.approval&&['preparing','needs_review'].includes(job.status))).flatMap(job=>{
      if(job.approval&&['approved','approval_failed','preparing','needs_review'].includes(job.status))return [{at:job.approval.at,title:job.title,step:job.flowStep,purpose:job.purpose,status:job.status,...(['approved','approval_failed'].includes(job.status)?{approvalJobId:job.id}:{}),error:job.error}];
      const dates=job.batches?.map(batch=>batch.scheduledAt).filter(Boolean);
      const slots=dates?.length?dates:[job.submittedAt||job.createdAt];
      const cleanup=job.batches?.some(batch=>batch.listName && batch.campaignId && !batch.listCleanup);
      return slots.map((at,index)=>({
        at,title:job.title,step:job.flowStep,purpose:job.purpose,status:job.status,
        ...(cleanup && index===slots.length-1 ? {cleanupJobId:job.id} : {}),
      }));
    });
    return json({posts,calendar,scheduled});
  }
  if(path==='/api/mailing/flow-settings'){
    if(request.method==='GET'){
      return json({...await flowSettings(db,workspaceUserId),fields:FLOW_FIELDS,canEdit:canManageConnections});
    }
    if(request.method==='PUT'){
      if(!canManageConnections)throw failure('Seul l’administrateur peut modifier les flux.',403);
      const input=await bodyJson(request,4096);
      const rules=validateFlowRules(input?.rules);
      if(!rules||!Number.isSafeInteger(input?.revision)||input.revision<0) {
        throw failure('Saisissez des délais valides et respectez l’ordre des relances et rappels.');
      }
      const saved=input.revision===0
        ? await db.prepare('INSERT INTO studio_mailing_flow_settings (workspace_id,rules_json,revision) VALUES (?,?,1) ON CONFLICT(workspace_id) DO NOTHING RETURNING revision')
          .bind(workspaceUserId,JSON.stringify(rules)).first()
        : await db.prepare('UPDATE studio_mailing_flow_settings SET rules_json = ?, revision = revision + 1 WHERE workspace_id = ? AND revision = ? RETURNING revision')
          .bind(JSON.stringify(rules),workspaceUserId,input.revision).first();
      if(!saved)throw failure('Les réglages ont changé. Rechargez-les avant de modifier les délais.',409);
      return json({rules,revision:saved.revision,fields:FLOW_FIELDS,canEdit:true});
    }
  }
  if(path==='/api/mailing/flow'&&request.method==='GET'){
    const postId=Number(new URL(request.url).searchParams.get('postId'));
    const post=(await fetchPublishedContent(fetchImpl,{includePastEvents:true})).find(item=>item.id===postId);
    if(!post)throw failure('Choisissez une publication disponible.',404);
    return json({steps:await currentFlow(db,workspaceUserId,post)});
  }
  if(path==='/api/mailing/flow-date'&&request.method==='PUT'){
    if(!canScheduleMailing)throw failure('Votre compte ne peut pas modifier le calendrier des envois.',403);
    const {postId,flowStep,date}=await bodyJson(request,4096)??{};
    const parsed=typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)?new Date(date):null;
    const parisDay=new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris'});
    if(!Number.isSafeInteger(postId)||typeof flowStep!=='string'||!parsed||
        !Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date||date<parisDay.format(new Date())){
      throw failure('Choisissez une date à partir d’aujourd’hui.');
    }
    const post=(await fetchPublishedContent(fetchImpl,{includePastEvents:true})).find(item=>item.id===postId);
    if(!post)throw failure('Cette publication n’est plus disponible.',404);
    const step=(await currentFlow(db,workspaceUserId,post)).find(({id})=>id===flowStep);
    if(!step||!['ready','upcoming'].includes(step.status)){
      throw failure('Cet e-mail ne peut plus être déplacé.',409);
    }
    if(step.eventAt){
      const eventTime=Date.parse(step.eventAt);
      const eventDay=parisDay.format(eventTime);
      const latest=parisDay.format(eventTime-(step.minimumHours??0)*3600000);
      if(step.purpose==='thanks' ? date<eventDay : date>=eventDay||date>latest){
        throw failure('Cette date est hors de la fenêtre d’envoi de l’événement.');
      }
    }
    const requestId='flow:'+await hash([workspaceUserId,post.id,step.id]);
    const saved=await db.prepare(`
      INSERT INTO studio_mailing_flow_dates (workspace_id,post_id,step_id,scheduled_day)
      SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM studio_mailing_jobs WHERE request_id = ?)
        AND NOT EXISTS (SELECT 1 FROM studio_mailing_flow_cancellations WHERE workspace_id = ? AND post_id = ? AND step_id = ?)
      ON CONFLICT(workspace_id,post_id,step_id) DO UPDATE SET scheduled_day=excluded.scheduled_day
      RETURNING scheduled_day
    `).bind(workspaceUserId,post.id,step.id,date,requestId,workspaceUserId,post.id,step.id).first();
    if(!saved)throw failure('Cet e-mail a changé. Actualisez le calendrier.',409);
    return json({date:saved.scheduled_day});
  }
  if(path==='/api/mailing/flow-cancellation'&&request.method==='PUT'){
    if(!canScheduleMailing)throw failure('Votre compte ne peut pas modifier le calendrier des envois.',403);
    const input=await bodyJson(request,4096);
    if(!Number.isSafeInteger(input?.postId)||typeof input?.flowStep!=='string'||typeof input?.cancelled!=='boolean'){
      throw failure('Choisissez un e-mail du calendrier.');
    }
    const post=(await fetchPublishedContent(fetchImpl,{includePastEvents:true})).find(item=>item.id===input.postId);
    if(!post)throw failure('Cette publication n’est plus disponible.',404);
    const step=(await currentFlow(db,workspaceUserId,post)).find(({id})=>id===input.flowStep);
    if(!step||!['ready','upcoming','waiting','cancelled'].includes(step.status)){
      throw failure('Cet e-mail ne peut plus être modifié dans le calendrier.',409);
    }
    if(!input.cancelled){
      await db.prepare('DELETE FROM studio_mailing_flow_cancellations WHERE workspace_id = ? AND post_id = ? AND step_id = ?')
        .bind(workspaceUserId,post.id,step.id).run();
      return json({cancelled:false});
    }
    if(step.status==='cancelled')return json({cancelled:true});
    const requestId='flow:'+await hash([workspaceUserId,post.id,step.id]);
    const saved=await db.prepare(`
      INSERT INTO studio_mailing_flow_cancellations (workspace_id,post_id,step_id,updated_at,actor_user_id)
      SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM studio_mailing_jobs WHERE request_id = ?)
      ON CONFLICT(workspace_id,post_id,step_id) DO UPDATE SET updated_at=excluded.updated_at,actor_user_id=excluded.actor_user_id
      RETURNING step_id`
    ).bind(workspaceUserId,post.id,step.id,new Date().toISOString(),user.userId,requestId).first();
    if(!saved)throw failure('L’envoi est déjà en cours. Actualisez le calendrier.',409);
    return json({cancelled:true});
  }
  if(path==='/api/mailing/registration-template'&&request.method==='GET'){
    if(!canManageConnections)throw failure('Le modèle Brevo est réservé à l’administration.',403);
    return new Response(renderRegistrationTemplate(),{headers:{
      'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
      'Content-Type':'text/html; charset=utf-8',
      'Content-Disposition':'attachment; filename="confirmation-evenement-brevo.html"',
    }});
  }
  if(path==='/api/mailing/automation-preview'&&request.method==='GET'){
    const kind=new URL(request.url).searchParams.get('kind');
    if(!['welcome','registration','unsubscribe'].includes(kind))throw failure('Modèle inconnu.');
    return json(renderAutomationPreview(kind));
  }
  if(path==='/api/mailing/registrations/overview'&&request.method==='GET'){
    const posts=await fetchPublishedContent(fetchImpl,{includePastEvents:true});
    const events=await Promise.all(posts.filter(post=>post.type==='evenement').map(async post=>{
      const item={
        id:post.id,title:post.title,url:post.url,date:post.date,past:post.past,
        registrationSource:post.registrationSource,count:null,
      };
      if(!['studio','wordpress'].includes(post.registrationSource))return item;
      try{
        return {...item,count:await registrationCount(post,{db,workspaceUserId,listWordPressRegistrations})};
      }catch{
        return {...item,error:post.registrationSource==='wordpress'
          ? 'Nombre d’inscrits indisponible. Vérifiez la connexion WordPress.'
          : 'Nombre d’inscrits indisponible. Vérifiez le stockage du Studio.'};
      }
    }));
    return json({events,canExport:role!=='personal'&&canManageConnections});
  }
  if(path==='/api/mailing/registrations.csv'&&request.method==='GET'){
    if(role==='personal'||!canManageConnections)throw failure('L’export est réservé aux administrateurs de l’espace partagé.',403);
    const eventPostId=Number(new URL(request.url).searchParams.get('postId'));
    if(!Number.isSafeInteger(eventPostId)||eventPostId<=0)throw failure('Choisissez un événement WordPress.');
    const post=(await fetchPublishedContent(fetchImpl,{includePastEvents:true})).find(event=>event.id===eventPostId);
    if(!post||!['studio','wordpress'].includes(post.registrationSource))throw failure('Aucune liste d’inscrits accessible pour cet événement.',404);
    const lines=['Nom,Email,Inscription UTC'];
    const cell=value=>{
      const text=String(value??'');
      return '"'+(/^[\s]*[=+@-]/u.test(text)?"'":"")+text.replaceAll('"','""')+'"';
    };
    let afterEmail='';
    for(;;){
      const page=await registrationPage(post,afterEmail,{db,workspaceUserId,listWordPressRegistrations});
      for(const row of page)lines.push([row.name,row.email,row.created_at].map(cell).join(','));
      if(page.length<500)break;
      afterEmail=page.at(-1).email;
    }
    return new Response('\uFEFF'+lines.join('\r\n'),{headers:{
      'Content-Type':'text/csv; charset=utf-8','Cache-Control':'private, no-store',
      'Content-Disposition':`attachment; filename="inscriptions-${eventPostId}.csv"`,
      'X-Content-Type-Options':'nosniff',
    }});
  }
  if(path==='/api/mailing/status'&&request.method==='GET'){
    let connected=false;
    const checked=(status,reason,fields={})=>json({
      status,reason,connected,lastCheckedAt:new Date().toISOString(),connectionManaged,
      canManageConnections,canScheduleMailing,eligible:null,senderEmail:null,readyToSend:false,
      dayCap:null,maxAudience:null,...fields,
    });
    try{
      const key=await connectionKey();
      if(!key)return checked('needs_configuration','credentials_missing');
      const account=await expectedAccount(key,fetchImpl);
      connected=true;
      await verifyNewsletterList(key,fetchImpl);
      const quota=campaignQuota(account);
      if(!quota)return checked('needs_configuration','plan_mismatch');
      const limits={plan:quota.type,dayCap:quota.dayCap,maxAudience:quota.maxAudience,remaining:quota.remaining,reserve:quota.reserve};
      const [people,sender]=await Promise.all([audience(key,fetchImpl),publicSender(key,fetchImpl,env.BREVO_SENDER_EMAIL)]);
      if(!sender)return checked('needs_configuration','sender_not_ready',{eligible:people.length});
      if(!quota.remaining)return checked('unavailable','quota_exhausted',{...limits,eligible:people.length,senderEmail:sender.email});
      return checked('ready',null,{...limits,eligible:people.length,senderEmail:sender.email,readyToSend:canScheduleMailing});
    }catch(error){
      if([401,403].includes(error.providerStatus))return checked('needs_configuration','credentials_rejected',{connected:false});
      if(error.reason)return checked('needs_configuration',error.reason,{connected});
      return checked('unavailable','provider_unavailable');
    }
  }
  if(path==='/api/mailing/setup'&&request.method==='POST'){
    if(!canManageConnections)throw failure('Seul l’administrateur peut modifier la connexion Brevo.',403);
    if(connectionManaged)throw failure('La connexion Brevo est gérée par le serveur.',409);
    const {apiKey}=await bodyJson(request);
    if(typeof apiKey!=='string'||apiKey.trim().length<30||apiKey.length>256||/[\r\n]/.test(apiKey))throw failure('Saisissez une clé API v3 Brevo complète.');
    const clean=apiKey.trim();
    await expectedAccount(clean,fetchImpl);
    const encrypted=await encryptToken(clean,env),now=new Date().toISOString();
    await db.prepare('INSERT INTO studio_connections (user_id, encrypted_token, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET encrypted_token=excluded.encrypted_token,updated_at=excluded.updated_at').bind('brevo:'+workspaceUserId,encrypted,now).run();
    return json({ok:true});
  }
  if(path==='/api/mailing/event-list'&&request.method==='POST'){
    if(!canScheduleMailing)throw failure('Votre compte ne peut pas modifier une liste Brevo.',403);
    const input=await bodyJson(request,600000);
    const post=(await fetchPublishedContent(fetchImpl,{includePastEvents:true})).find(item=>item.id===input?.postId&&item.type==='evenement');
    if(!post||post.registrationSource==='none')throw failure('Choisissez un événement avec inscription.');
    const registrations=await eventEmails(post,input,{db,workspaceUserId,listWordPressRegistrations});
    if(registrations===null)throw failure('Renseignez la liste complète des inscrits.',409);
    if(registrations.length>2000)throw failure('La liste dépasse la capacité de vérification du Studio.',409);
    const key=await connectionKey();
    if(!key)throw failure('Connectez Brevo pour synchroniser les inscrits.',409);
    await expectedAccount(key,fetchImpl);
    return json(await syncEventList(key,post,registrations,{db,workspaceUserId,fetchImpl}));
  }
  if(path==='/api/mailing/preview'&&request.method==='POST'){
    const input=await bodyJson(request,600000);
    const draft=await flowDraft(input,fetchImpl,db,workspaceUserId,{preview:true});
    let recipients;
    try{
      recipients=await mailingAudience(draft,input,{db,workspaceUserId,connectionKey,fetchImpl,listWordPressRegistrations});
      if (draft.kind==='event_registrants' && recipients.people) {
        const key=await Promise.resolve(connectionKey()).catch(()=>null);
        if (key) {
          const account=await expectedAccount(key,fetchImpl).catch(()=>null);
          recipients.quota=campaignQuota(account);
        }
      }
    }catch(error){
      recipients={people:null,registeredCount:null,problem:error.status===400?error.message:'Le Studio n’a pas pu vérifier les destinataires.'};
    }
    const {post,email,intro,kind}=draft;
    const approvalAt=input.approve?approvalDate(draft,input):null;
    const problem=approvalAt ? (recipients.problem||approvalProblem(draft,input,approvalAt)) : (audienceProblem(draft,recipients,recipients.quota)||flowConfirmation(draft,input));
    const name=kind==='event_registrants'?`Inscrits · ${post.title}`
      :kind==='newsletter_unregistered'?`La Newsletter · hors inscrits à « ${post.title} »`:'La Newsletter';
    return json({
      post,email,intro,
      audience:{kind,name,count:recipients.people?.length??null,registeredCount:recipients.registeredCount,
        excludedCount:recipients.excluded?.length??null,problem},
      ...(approvalAt?{approvalAt,approvalHash:await approvalHash(draft,approvalAt)}:{}),
      contentHash:await mailingHash(draft,recipients.people),
    });
  }
  if(path==='/api/mailing/jobs'&&request.method==='GET'){
    const rows=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20').bind(workspaceUserId).all();
    return json({jobs:(rows.results||[]).map(row=>JSON.parse(row.state_json))});
  }
  if(path==='/api/mailing/cleanup'&&request.method==='POST'){
    if(!canScheduleMailing)throw failure('Votre compte ne peut pas nettoyer les listes de campagne.',403);
    const {jobId}=await bodyJson(request,1024);
    if(typeof jobId!=='string'||!/^[0-9a-f-]{36}$/i.test(jobId))throw failure('Référence de campagne invalide.');
    const saved=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE id = ? AND user_id = ?')
      .bind(jobId,workspaceUserId).first();
    const job=saved ? JSON.parse(saved.state_json) : null;
    if(!job || !['scheduled','submitted','needs_review'].includes(job.status))throw failure('Cette campagne ne peut pas être vérifiée.',409);
    const key=await connectionKey();
    if(!key)throw failure('Connectez Brevo pour vérifier la campagne.',409);
    await expectedAccount(key,fetchImpl);
    const result=await cleanupCampaignLists(key,job,fetchImpl);
    await saveJob(db,job);
    return json({job,cleanup:result});
  }
  if(path==='/api/mailing/approve'&&request.method==='POST'){
    if(!canScheduleMailing)throw failure('Votre compte ne peut pas programmer de newsletter.',403);
    const input=await bodyJson(request,600000);
    if(input?.confirmed!==true||typeof input.approvalHash!=='string'||(!input.flowStep&&(typeof input.requestId!=='string'||!/^[0-9a-f-]{36}$/i.test(input.requestId))))throw failure('Relisez et confirmez cet envoi.');
    const requestId=input.flowStep?'flow:'+await hash([workspaceUserId,input.postId,input.flowStep]):input.requestId;
    const existing=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE request_id = ? AND user_id = ?').bind(requestId,workspaceUserId).first();
    if(existing)return json({job:JSON.parse(existing.state_json)});
    const draft=await flowDraft(input,fetchImpl,db,workspaceUserId,{preview:true});
    const at=approvalDate(draft,input);
    const problem=approvalProblem(draft,input,at);
    if(problem)throw failure(problem,409);
    if(input.approvalAt!==at||input.approvalHash!==await approvalHash(draft,at))throw failure('L’e-mail ou sa date a changé. Actualisez l’aperçu.',409);
    const key=await connectionKey();
    if(!key)throw failure('Connectez Brevo avant de valider cet envoi.',503);
    await expectedAccount(key,fetchImpl);
    const approvedInput={postId:draft.post.id,purpose:draft.purpose,audience:draft.kind,registrationsOpen:input.registrationsOpen===true,...(draft.flow?{flowStep:draft.flow.id}:{})};
    for(const field of ['subject','intro','previewText'])if(typeof input[field]==='string')approvedInput[field]=input[field];
    const now=new Date().toISOString();
    const job={id:draft.flow?crypto.randomUUID():requestId,postId:draft.post.id,title:draft.post.title,type:draft.post.type,purpose:draft.purpose,audience:draft.kind,
      actorUserId:user.userId,createdAt:now,...(draft.flow?{flowStep:draft.flow.id,eventAt:draft.flow.eventAt}:{}),status:'approved',batches:[],error:null,
      approval:{at,hash:input.approvalHash,input:approvedInput}};
    await db.prepare(`INSERT OR IGNORE INTO studio_mailing_jobs (id,user_id,request_id,content_hash,state_json,created_at,updated_at)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM studio_mailing_flow_cancellations WHERE workspace_id=? AND post_id=? AND step_id=?)
      AND (SELECT scheduled_day FROM studio_mailing_flow_dates WHERE workspace_id=? AND post_id=? AND step_id=?) IS ?`)
      .bind(job.id,workspaceUserId,requestId,input.approvalHash,JSON.stringify(job),now,now,workspaceUserId,draft.post.id,draft.flow?.id??null,workspaceUserId,draft.post.id,draft.flow?.id??null,draft.flow?.manualDate??null).run();
    const saved=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE request_id = ? AND user_id = ?').bind(requestId,workspaceUserId).first();
    if(!saved)throw failure('Cet envoi a changé dans le calendrier. Actualisez l’aperçu.',409);
    return json({job:JSON.parse(saved.state_json)});
  }
  if(path==='/api/mailing/cancel-approved'&&request.method==='POST'){
    if(!canScheduleMailing)throw failure('Votre compte ne peut pas modifier le calendrier.',403);
    const {jobId}=await bodyJson(request,1024);
    const saved=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE id=? AND user_id=?').bind(jobId,workspaceUserId).first();
    const job=saved&&JSON.parse(saved.state_json);
    if(!job||!['approved','approval_failed'].includes(job.status))throw failure('Cet envoi ne peut plus être modifié.',409);
    job.status='not_sent';job.error='Validation retirée.';
    const cancelled=await db.prepare(`UPDATE studio_mailing_jobs SET request_id=?,state_json=?,updated_at=? WHERE id=? AND user_id=? AND state_json=? RETURNING id`)
      .bind(job.id,JSON.stringify(job),new Date().toISOString(),job.id,workspaceUserId,saved.state_json).first();
    if(!cancelled)throw failure('L’envoi est déjà en cours.',409);
    return json({ok:true});
  }
  if(path==='/api/mailing/run-approved'&&request.method==='POST'){
    if(role!=='owner')throw failure('Exécution réservée au propriétaire.',403);
    const now=new Date();
    const rows=await db.prepare(`SELECT state_json FROM studio_mailing_jobs WHERE user_id=? AND json_extract(state_json,'$.status')='approved' AND json_extract(state_json,'$.approval.at')<=? ORDER BY json_extract(state_json,'$.approval.at') LIMIT 20`).bind(workspaceUserId,now.toISOString()).all();
    const results=[];
    for(const row of rows.results){
      const job=JSON.parse(row.state_json);
      try{
        if(parisDay.format(new Date(job.approval.at))!==parisDay.format(now))throw failure('Le jour prévu est passé. Validez de nouveau cet envoi.',409);
        const internal=new Request(request.url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...job.approval.input,confirmed:true,requestId:job.id,contentHash:job.approval.hash})});
        const reply=await handleMailingRequest('/api/mailing/send',internal,env,user,{db,bodyJson,encryptToken,decryptToken,fetchImpl,listWordPressRegistrations,access,approvedJob:job});
        const result=await reply.json();
        results.push({id:job.id,status:result.job?.status||'approval_failed'});
      }catch(error){
        const failed={...job,status:'approval_failed',error:error.message};
        await db.prepare('UPDATE studio_mailing_jobs SET state_json=?,updated_at=? WHERE id=? AND user_id=? AND state_json=?')
          .bind(JSON.stringify(failed),new Date().toISOString(),job.id,workspaceUserId,row.state_json).run();
        results.push({id:job.id,status:'approval_failed'});
      }
    }
    return json({processed:results.length,results});
  }
  if(path==='/api/mailing/send'&&request.method==='POST'){
    if(!canScheduleMailing)throw failure('Votre compte ne peut pas programmer de newsletter.',403);
    const input=await bodyJson(request,600000);
    if(input?.confirmed!==true||typeof input?.requestId!=='string'||!/^[0-9a-f-]{36}$/i.test(input.requestId)||typeof input.contentHash!=='string')throw failure('Relisez l’aperçu et confirmez cet envoi.');
    const requestId=input.flowStep===undefined ? input.requestId : 'flow:'+await hash([workspaceUserId,input.postId,input.flowStep]);
    const prior=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE request_id = ? AND user_id = ?').bind(requestId,workspaceUserId).first();
    if(prior&&(!approvedJob||JSON.parse(prior.state_json).status!=='approved'||JSON.parse(prior.state_json).id!==approvedJob.id))return json({job:JSON.parse(prior.state_json)});
    if(approvedJob&&!prior)throw failure('Cette validation a été retirée.',409);
    const key=await connectionKey();
    if(!key)throw failure('La connexion Brevo doit être configurée avant de programmer cet envoi.',503);
    const draft=await flowDraft(input,fetchImpl,db,workspaceUserId,{ownJobId:approvedJob?.id});
    if(approvedJob&&await approvalHash(draft,approvedJob.approval.at)!==approvedJob.approval.hash)throw failure('Le contenu ou le calendrier a changé depuis la validation.',409);
    const {post,email,purpose,kind}=draft;
    const eventNotice=kind==='event_registrants';
    const immediate=Boolean(approvedJob)||Boolean(draft.flow)||kind==='newsletter_unregistered';

    const account=await expectedAccount(key,fetchImpl);
    const quota=campaignQuota(account);
    if(!quota)throw failure('Le forfait e-mail actif de Brevo n’a pas pu être vérifié.',409);
    if(!quota.remaining)throw failure('Le quota Brevo est atteint. Réessayez après son renouvellement.',409);
    const recipients=await mailingAudience(draft,input,{db,workspaceUserId,connectionKey:()=>key,fetchImpl,listWordPressRegistrations,account});
    const contentHash=await mailingHash(draft,recipients.people);
    if(!approvedJob&&recipients.people&&contentHash!==input.contentHash)throw failure('La publication, l’e-mail ou les destinataires ont changé. Recommencez la prévisualisation.',409);
    const problem=audienceProblem(draft,recipients,quota,Boolean(approvedJob))||flowConfirmation(draft,input);
    if(problem)throw failure(problem,409);
    const {people}=recipients;
    const sender=await publicSender(key,fetchImpl,env.BREVO_SENDER_EMAIL);
    if(!sender)throw failure('Authentifiez heritage-libanais.fr et activez une adresse expéditrice sur ce domaine avant un envoi public.',409);
    const replyTo=typeof env.BREVO_REPLY_TO==='string'&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.BREVO_REPLY_TO)?env.BREVO_REPLY_TO:sender.email;
    const time=new Date();
    const batches=await scheduleMailingBatches({people,quota,eventNotice,immediate,db,workspaceUserId,time,post,purpose});
    const planned=batches.map(batch=>({count:batch.recipients.length,scheduledAt:batch.scheduledAt,status:'planned'}));
    const now=time.toISOString(),job={id:approvedJob?.id??crypto.randomUUID(),postId:post.id,title:post.title,type:post.type,purpose,audience:kind,contentHash,actorUserId:approvedJob?.actorUserId??user.userId,createdAt:approvedJob?.createdAt??now,...(approvedJob?{approval:{at:approvedJob.approval.at,hash:approvedJob.approval.hash}}:{}),...(draft.flow?{flowStep:draft.flow.id,eventAt:draft.flow.eventAt}:{}),status:'preparing',batches:planned,error:null};
    const claimed=approvedJob&&await db.prepare(`UPDATE studio_mailing_jobs SET content_hash=?,state_json=?,updated_at=? WHERE id=? AND user_id=? AND state_json=? RETURNING id`)
      .bind(contentHash,JSON.stringify(job),now,approvedJob.id,workspaceUserId,prior.state_json).first();
    if(approvedJob&&!claimed){
      const existing=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE id=? AND user_id=?').bind(approvedJob.id,workspaceUserId).first();
      return json({job:existing?JSON.parse(existing.state_json):approvedJob});
    }
    const reserved=claimed||await db.prepare(`
      INSERT OR IGNORE INTO studio_mailing_jobs (id,user_id,request_id,content_hash,state_json,created_at,updated_at)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM studio_mailing_flow_cancellations WHERE workspace_id = ? AND post_id = ? AND step_id = ?
      ) AND (
        SELECT scheduled_day FROM studio_mailing_flow_dates WHERE workspace_id = ? AND post_id = ? AND step_id = ?
      ) IS ? AND NOT EXISTS (
        SELECT 1 FROM json_each(?) AS next
        WHERE json_extract(next.value,'$.scheduledAt') IS NOT NULL
          AND json_extract(next.value,'$.count') + COALESCE((
            SELECT SUM(json_extract(batch.value,'$.count'))
            FROM studio_mailing_jobs AS other, json_each(other.state_json,'$.batches') AS batch
            WHERE other.user_id = ? AND json_extract(other.state_json,'$.status') <> 'not_sent'
              AND json_extract(batch.value,'$.scheduledAt') = json_extract(next.value,'$.scheduledAt')
          ),0) > ?
      ) RETURNING id`
    ).bind(job.id,workspaceUserId,requestId,contentHash,JSON.stringify(job),now,now,
      workspaceUserId,post.id,draft.flow?.id??null,workspaceUserId,post.id,draft.flow?.id??null,draft.flow?.manualDate??null,
      JSON.stringify(!immediate && quota.dayCap ? planned : []),workspaceUserId,quota.dayCap??0).first();
    const existing=await db.prepare('SELECT state_json FROM studio_mailing_jobs WHERE request_id = ? AND user_id = ?').bind(requestId,workspaceUserId).first();
    if(!existing){
      if(draft.flow&&!reserved)throw failure('Cet e-mail a changé dans le calendrier. Recommencez la prévisualisation.',409);
      throw failure('Un autre envoi a pu réserver le même quota. Actualisez le calendrier puis réessayez.',409);
    }
    if(JSON.parse(existing.state_json).id!==job.id)return json({job:JSON.parse(existing.state_json)});
    const verifyImmediateSend=async()=>{
      const latestDraft=await flowDraft(input,fetchImpl,db,workspaceUserId,{ownJobId:job.id});
      const latestAccount=await expectedAccount(key,fetchImpl);
      const latest=await mailingAudience(latestDraft,input,{db,workspaceUserId,connectionKey:()=>key,fetchImpl,listWordPressRegistrations,account:latestAccount});
      if(audienceProblem(latestDraft,latest,undefined,Boolean(approvedJob))||await mailingHash(latestDraft,latest.people)!==contentHash){
        throw failure('La publication, l’e-mail ou les destinataires ont changé. Recommencez la prévisualisation.',409);
      }
      const latestQuota=campaignQuota(latestAccount);
      if(!latestQuota)throw failure('Le forfait e-mail actif de Brevo n’a pas pu être vérifié.',409);
      return latestQuota;
    };
    let dispatchStarted=false;
    try{
      for(let i=0;i<batches.length;i++){
        const {scheduledAt,recipients}=batches[i];
        if(eventNotice){
          const part={count:recipients.length,scheduledAt,status:'preparing',batchId:crypto.randomUUID()};
          job.batches[i]=part;
          await saveJob(db,job);
          if(immediate){
            const latestQuota=await verifyImmediateSend();
            const problem=audienceProblem(draft,{people:recipients},latestQuota,Boolean(approvedJob));
            if(problem)throw failure(problem,409);
          }
          dispatchStarted=true;
          const result=await brevo(key,'/smtp/email',{method:'POST',body:{
            sender:{email:sender.email,name:'Héritage Libanais'},replyTo:{email:replyTo},subject:email.subject,htmlContent:email.html,
            ...(scheduledAt?{scheduledAt}:{}),batchId:part.batchId,messageVersions:recipients.map(({email})=>({to:[{email}]})),
          },fetchImpl});
          if(result?.messageIds?.length!==recipients.length)throw failure('Brevo n’a pas confirmé la programmation de tous les e-mails.',502);
          part.status=immediate?'submitted':'scheduled';
          await saveJob(db,job);
          continue;
        }
        const listName=`Mailing Héritage Libanais · ${job.id.slice(0,8)} · ${i+1}/${batches.length}`;
        const campaignName=`${post.type==='evenement'?EVENT_MAILS[purpose].label:'La Newsletter'} · ${post.title} · ${job.id.slice(0,8)} · ${i+1}/${batches.length}`;
        const list=await brevo(key,'/contacts/lists',{method:'POST',body:{name:listName,folderId:MAILING_FOLDER},fetchImpl});
        if(!Number.isSafeInteger(list?.id)||list.id<=0||list.id===NEWSLETTER_LIST)throw failure('La liste de diffusion n’a pas été créée.',502);
        const part={listId:list.id,listName,campaignName,count:recipients.length,scheduledAt,campaignId:null,status:'list_created'};job.batches[i]=part;await saveJob(db,job);
        await setListMembers(key,list.id,'add',recipients.map(person=>person.id),fetchImpl);
        part.status='list_ready';await saveJob(db,job);
        const campaign=await brevo(key,'/emailCampaigns',{method:'POST',body:{name:campaignName,sender:{email:sender.email,name:'Héritage Libanais'},replyTo,subject:email.subject,previewText:email.previewText,htmlContent:email.html,
          recipients:{listIds:[list.id]},...(scheduledAt?{scheduledAt}:{})},fetchImpl});
        if(!Number.isSafeInteger(campaign?.id))throw failure('La campagne Brevo n’a pas été créée.',502);
        part.campaignId=campaign.id;part.status='campaign_created';await saveJob(db,job);
        if(immediate){
          await verifyListMembers(key,list.id,new Set(people.map(person=>person.id)),fetchImpl);
          const latestQuota=await verifyImmediateSend();
          const problem=audienceProblem(draft,{people:recipients},latestQuota,Boolean(approvedJob));
          if(problem)throw failure(problem,409);
          dispatchStarted=true;
          await brevo(key,`/emailCampaigns/${campaign.id}/sendNow`,{method:'POST',fetchImpl});
          part.status='submitted';await saveJob(db,job);
          continue;
        }
        let detail=await brevo(key,`/emailCampaigns/${campaign.id}?excludeHtmlContent=true`,{fetchImpl});
        if(detail?.status==='draft'){
          await brevo(key,`/emailCampaigns/${campaign.id}`,{method:'PUT',body:{scheduledAt},fetchImpl});
          detail=await brevo(key,`/emailCampaigns/${campaign.id}?excludeHtmlContent=true`,{fetchImpl});
        }
        if(!['queued','in_process','inProcess','sent'].includes(detail?.status))throw failure('Brevo a conservé la campagne en brouillon. Aucun envoi automatique confirmé.',502);
        part.status=detail.status;await saveJob(db,job);
      }
      job.status=immediate?'submitted':'scheduled';if(draft.flow)job.submittedAt=new Date().toISOString();await saveJob(db,job);return json({job});
    }catch(e){
      job.error=e.message;
      if(approvedJob&&!dispatchStarted){
        job.status='approval_failed';
        await saveJob(db,job);
      }else if(draft.flow&&!dispatchStarted){
        job.status='not_sent';
        await db.prepare('UPDATE studio_mailing_jobs SET request_id = ?, state_json = ?, updated_at = ? WHERE id = ?')
          .bind(job.id,JSON.stringify(job),new Date().toISOString(),job.id).run();
      }else{
        job.status='needs_review';
        await saveJob(db,job);
      }
      return json({job},e.status===409?409:502);
    }
  }
  return null;
}
