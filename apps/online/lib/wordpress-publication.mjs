import {eventDateTime, renderEventPage} from '../public/private-studio/studio-event-page.mjs';
import {renderPublicationContent,storyCoverMedia} from '../public/private-studio/studio-publication-page.mjs';
import {eventIcon} from '../public/private-studio/studio-model.mjs';
export {eventDateTime};

const SITE = 'heritage-libanais.fr';
const OAUTH_API = `https://public-api.wordpress.com/wp/v2/sites/${SITE}`;
const APP_API = `https://${SITE}/wp-json/wp/v2`;
function wordpressAccess(connection) {
  if (typeof connection === 'string' && connection) return {api:OAUTH_API,authorization:`Bearer ${connection}`};
  if (connection?.type === 'application-password' && /^[A-Za-z0-9_.@+\-]{1,200}$/.test(connection.username) && typeof connection.password === 'string' && connection.password.length >= 16) {
    return {api:APP_API,authorization:`Basic ${btoa(`${connection.username}:${connection.password}`)}`};
  }
  throw failure('La connexion WordPress doit être configurée par l’administrateur.',503);
}

const failure = (message, status = 502) => Object.assign(new Error(message), { status });
export function wordpressPostFromProposal(proposal, slug, uploadedMedia = []) {
  if (!proposal?.output?.title?.trim() || (!proposal.output.siteEvent&&!proposal?.basis?.sourceText?.trim()&&!proposal?.output?.slides?.length&&!proposal?.output?.composition?.cartes?.length)) throw failure('Le titre et le texte validé sont nécessaires avant publication.', 400);
  if (!/^studio-[a-f0-9]{24}$/.test(slug)) throw failure('Référence de publication invalide.', 400);
  const event = proposal.output.contentType === 'evenement' || proposal.basis.contentType === 'evenement';
  const cover = event ? (proposal.output.siteEvent && eventIcon(proposal.basis) ? undefined : uploadedMedia[0]) : storyCoverMedia(proposal, uploadedMedia);
  return {
    title: proposal.output.title.trim(),
    excerpt: String(proposal.output.summary || '').trim(),
    content: proposal.output.siteEvent ? renderEventPage(proposal, uploadedMedia[0]) : renderPublicationContent(proposal, uploadedMedia),
    ...(cover ? {featured_media:cover.id} : {}),
    slug,
    status: 'publish',
  };
}

async function requestWordPress(connection, url, options, fetchImpl) {
  const {authorization}=wordpressAccess(connection);
  const response = await fetchImpl(url, {
    ...options,
    headers: { Authorization: authorization, Accept: 'application/json', ...(options?.body ? {'Content-Type':'application/json'} : {}) },
    signal: AbortSignal.timeout(15000),
  }).catch(()=>{throw failure('WordPress ne répond pas. Vérifiez la publication avant de réessayer.');});
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const authorizationFailed = response.status === 401 || response.status === 403;
    throw Object.assign(
      failure(authorizationFailed ? 'La connexion WordPress a été refusée.' : `WordPress a refusé l’opération (${response.status}).`, authorizationFailed ? 503 : 502),
      { wordpressStatus: response.status, wordpressCode: payload?.code },
    );
  }
  return payload;
}

export async function wordpressTraffic(token,fetchImpl=fetch,{includeRanking=true}={}) {
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date());
  const sunday=new Date(today+'T12:00:00Z');
  sunday.setUTCDate(sunday.getUTCDate()-(sunday.getUTCDay()||7));
  const date=sunday.toISOString().slice(0,10);
  const api='https://public-api.wordpress.com/rest/v1.1/sites/258376063/stats/';
  const get=async route=>{
    const response=await fetchImpl(api+route,{
      headers:{Authorization:`Bearer ${token}`,Accept:'application/json'},
      signal:AbortSignal.timeout(12000),redirect:'error',
    }).catch(()=>{throw failure('WordPress.com ne répond pas pour les statistiques.');});
    if([401,403].includes(response.status)){
      throw failure('WordPress.com a refusé la lecture des statistiques. Vérifiez le jeton et ses droits sur le site.',503);
    }
    if(!response.ok)throw failure('Jetpack Stats est momentanément indisponible.');
    return response.json().catch(()=>null);
  };
  const ranking=includeRanking?get(`top-posts?period=week&date=${date}&num=1`).catch(()=>null):null;
  const [visits,top]=await Promise.all([get(`visits?unit=week&quantity=2&date=${date}`),ranking]);
  const {fields,data}=visits??{};
  const dateIndex=Array.isArray(fields)?fields.indexOf('period'):-1;
  const viewIndex=Array.isArray(fields)?fields.indexOf('views'):-1;
  const visitorIndex=Array.isArray(fields)?fields.indexOf('visitors'):-1;
  const weeks=Array.isArray(data)?data.filter(Array.isArray)
    .map(row=>({date:row[dateIndex],views:row[viewIndex],visitors:row[visitorIndex]}))
    .sort((a,b)=>String(a.date).localeCompare(String(b.date))):[];
  if(!weeks.length||weeks.some(week=>!/^\d{4}-\d{2}-\d{2}$/.test(week.date)||
      !Number.isSafeInteger(week.views)||!Number.isSafeInteger(week.visitors)||week.views<0||week.visitors<0)){
    throw failure('Les compteurs Jetpack sont indisponibles pour cette période.');
  }
  const posts=top?.days?.[date]?.postviews;
  const pages=Array.isArray(posts)?posts.filter(post=>typeof post?.title==='string'&&Number.isSafeInteger(post.views))
    .slice(0,5).map(({title,views})=>({title,views})):null;
  return {weeks,date,pages};
}

async function eventPluginRequest(connection, route, fetchImpl) {
  if (connection?.type !== 'application-password') {
    throw failure('Connectez WordPress avec un mot de passe d’application pour utiliser le module Événements.',409);
  }
  try {
    return await requestWordPress(connection,`https://${SITE}/wp-json/heritage-events/v1/${route}`,{method:'GET'},fetchImpl);
  } catch {
    throw failure('Le module Événements de WordPress ne répond pas. Vérifiez son activation et la connexion WordPress.',409);
  }
}

export async function verifyWordPressEventPlugin(connection, fetchImpl) {
  const status=await eventPluginRequest(connection,'status',fetchImpl);
  if(status?.ready!==true)throw failure('Activez le module Événements dans WordPress avant de publier.',409);
}

export async function wordpressEventRegistrations(connection, postId, afterEmail, fetchImpl) {
  if(!Number.isSafeInteger(postId)||postId<1)throw failure('Référence d’événement invalide.',400);
  const result=await eventPluginRequest(connection,`registrations/${postId}?after=${encodeURIComponent(afterEmail)}`,fetchImpl);
  if(!Array.isArray(result?.registrations)||result.registrations.length>500||
      result.registrations.some(row=>typeof row?.email!=='string'||!row.email||row.email===afterEmail)){
    throw failure('La liste d’inscrits WordPress ne peut pas être vérifiée.',502);
  }
  return result.registrations;
}

export async function verifyWordPressToken(connection,fetchImpl=fetch){
  const {api}=wordpressAccess(connection);
  if (typeof connection !== 'string') {
    const user=await requestWordPress(connection,`${api}/users/me?context=edit`,{method:'GET'},fetchImpl);
    if(!Number.isSafeInteger(user?.id))throw failure('Le compte WordPress ne répond pas comme prévu.');
  }
  const url=new URL(`${api}/posts`);
  url.searchParams.set('per_page','1');url.searchParams.set('context','edit');
  const posts=await requestWordPress(connection,url.href,{method:'GET'},fetchImpl);
  if(!Array.isArray(posts))throw failure('La connexion WordPress ne répond pas comme prévu.');
  return true;
}

async function reserveStudioPost(connection, key, kind, title, fetchImpl) {
  let reservation;
  try {
    reservation = await requestWordPress(connection, `https://${SITE}/wp-json/heritage-events/v1/publication-reservations`, {
      method: 'POST', body: JSON.stringify({ key, kind, title }),
    }, fetchImpl);
  } catch (error) {
    if (error.wordpressStatus === 404 && error.wordpressCode === 'rest_no_route') {
      throw failure('Le module WordPress de réservation doit être activé avant une nouvelle publication.', 409);
    }
    throw error;
  }
  if (!Number.isSafeInteger(reservation?.id) || reservation.id < 1 ||
      !['draft', 'publish'].includes(reservation.status) ||
      typeof reservation.slug_base !== 'string' || !reservation.slug_base ||
      (reservation.status === 'draft' && reservation.slug !== 'hl-studio-reservation-' + key)) {
    throw failure('WordPress n’a pas confirmé la réservation du dossier.');
  }
  return reservation;
}

async function digestHex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function studioAttachmentSlug(key, image) {
  const bytesHash = await digestHex(image.bytes);
  const fields = [key, image.mediaId, image.name, image.contentType, image.alt, image.credit, bytesHash];
  return 'hl-studio-media-' + (await digestHex(new TextEncoder().encode(JSON.stringify(fields)))).slice(0, 40);
}

function publishedMedia(payload, image) {
  if (!Number.isSafeInteger(payload?.id) || payload.id < 1 || !payload?.source_url?.startsWith('https://') ||
      (payload.mime_type && payload.mime_type !== image.contentType)) {
    throw failure('WordPress n’a pas accepté une image. La publication a été arrêtée.');
  }
  return {id:payload.id,mediaId:image.mediaId,url:payload.source_url,alt:image.alt,credit:image.credit};
}

async function uploadMedia(connection, image, fetchImpl, slug) {
  const {api,authorization}=wordpressAccess(connection);
  const url=`${api}/media`;
  if (slug) {
    const search = new URL(url);
    search.searchParams.set('slug', slug);
    search.searchParams.set('context', 'edit');
    const matches = await requestWordPress(connection, search.href, { method: 'GET' }, fetchImpl);
    if (!Array.isArray(matches) || matches.length > 1 || (matches.length && matches[0].slug !== slug)) {
      throw failure('WordPress n’a pas confirmé l’état du visuel transféré.');
    }
    if (matches.length) return publishedMedia(matches[0], image);
  }
  const form=new FormData();
  form.append('file',new Blob([image.bytes],{type:image.contentType}),image.name);
  form.append('alt_text',image.alt);
  if (slug) form.append('slug', slug);
  if (image.credit) form.append('caption',image.credit);
  const response=await fetchImpl(url,{method:'POST',headers:{Authorization:authorization,Accept:'application/json'},body:form,signal:AbortSignal.timeout(30000)}).catch(()=>{
    throw failure('Le transfert de l’image vers WordPress a échoué. Réessayez après avoir vérifié la connexion.');
  });
  const payload=await response.json().catch(()=>null);
  if (!response.ok || (slug && payload?.slug !== slug)) {
    throw failure('WordPress n’a pas confirmé le transfert de l’image. Vous pouvez reprendre la publication.');
  }
  return publishedMedia(payload, image);
}

export async function uploadWordPressMedia(connection,image,fetchImpl=fetch,slug){
  return uploadMedia(connection,image,fetchImpl,slug);
}

export async function deleteTemporaryInstagramMedia(connection,asset,fetchImpl=fetch) {
  if (!Number.isSafeInteger(asset.media_id) || asset.media_id < 1 ||
      !/^instagram-[1-9][0-9]*-[a-f0-9-]{36}$/.test(asset.cleanup_slug)) return 'retained';
  const {api} = wordpressAccess(connection);
  const url = `${api}/media/${asset.media_id}`;
  let media;
  try {
    media = await requestWordPress(connection, url + '?context=edit', {method:'GET'}, fetchImpl);
  } catch (error) {
    if (error.wordpressStatus === 404 && error.wordpressCode === 'rest_post_invalid_id') return 'deleted';
    throw error;
  }
  if (media?.id !== asset.media_id || media.slug !== asset.cleanup_slug || media.source_url !== asset.url ||
      ![null,0].includes(media.post)) return 'retained';
  try {
    const deleted = await requestWordPress(connection, url + '?force=true', {method:'DELETE'}, fetchImpl);
    if (deleted?.deleted !== true || deleted.previous?.id !== asset.media_id) {
      throw failure('WordPress n’a pas confirmé le nettoyage de la carte Instagram.');
    }
  } catch (error) {
    if (error.wordpressStatus !== 404 || error.wordpressCode !== 'rest_post_invalid_id') throw error;
  }
  return 'deleted';
}

export async function publishWordPressPost(connection, proposal, slug, fetchImpl = fetch, media = [], postId = null, options = {}) {
  const {api}=wordpressAccess(connection);
  const kind = options.kind || (proposal.output.contentType === 'evenement' || proposal.basis.contentType === 'evenement' ? 'evenement' : 'recit');
  let reservation = null;
  if (postId === null) {
    const search = new URL(`${api}/posts`);
    search.searchParams.set('slug', slug);
    search.searchParams.set('context', 'edit');
    search.searchParams.set('status', 'publish,draft,pending,future,private,trash');
    const existing = await requestWordPress(connection, search.href, {method:'GET'}, fetchImpl);
    if (!Array.isArray(existing)) throw failure('WordPress n’a pas confirmé la disponibilité de cette référence.');
    if (existing.length) {
      const post = existing[0];
      if (post.status !== 'publish' || !Number.isSafeInteger(post.id) || !post.link?.startsWith(`https://${SITE}/`)) {
        throw failure('Une publication WordPress existe déjà avec cette référence, mais son état doit être vérifié.', 409);
      }
      postId=post.id;
    } else if (connection?.type === 'application-password' && options.dossierKey) {
      reservation = await reserveStudioPost(connection, options.dossierKey, kind, proposal.output.title.trim(), fetchImpl);
      postId = reservation.id;
    }
  } else {
    const current = await requestWordPress(connection, `${api}/posts/${postId}?context=edit`, {method:'GET'}, fetchImpl);
    if (current?.status !== 'publish' || current.id !== postId) {
      throw failure('La publication WordPress a changé d’état. Vérifiez-la avant de la modifier.', 409);
    }
  }
  const uploaded = [];
  const images = kind === 'evenement' ? media.slice(0,1) : media;
  const recoverable = options.dossierKey && (reservation || options.readableSlug);
  for (const image of images) {
    const attachmentSlug = recoverable ? await studioAttachmentSlug(options.dossierKey, image) : undefined;
    uploaded.push(await uploadMedia(connection, image, fetchImpl, attachmentSlug));
  }
  const payload = wordpressPostFromProposal(proposal, slug, uploaded);
  if (reservation?.status === 'draft') {
    payload.slug = reservation.slug_base;
  } else if (postId !== null) {
    // Keep the existing permalink even if an editor changed the WordPress slug.
    delete payload.slug;
    delete payload.status;
    payload.featured_media ??= 0;
  }
  const endpoint = postId === null ? `${api}/posts` : `${api}/posts/${postId}`;
  const post = await requestWordPress(connection, endpoint, {method:'POST',body:JSON.stringify(payload)}, fetchImpl);
  if (!Number.isSafeInteger(post?.id) || (postId !== null && post.id !== postId) || post.status !== 'publish' || !post.link?.startsWith(`https://${SITE}/`)) {
    throw failure('WordPress a répondu sans publication vérifiable. Vérifiez le site avant de recommencer.');
  }
  if (reservation && (typeof post.slug !== 'string' || !post.slug ||
      (reservation.status === 'draft' && post.slug === reservation.slug))) {
    throw failure('WordPress n’a pas confirmé le permalien de la publication.');
  }
  return {
    id:post.id, url:post.link, status:post.status,
    ...(typeof post.slug === 'string' && post.slug && { slug: post.slug }),
    ...(recoverable && { reserved: true }),
  };
}

export async function trashWordPressPost(connection, postId, fetchImpl = fetch) {
  if (!Number.isSafeInteger(postId) || postId < 1) throw failure('Référence WordPress invalide.', 400);
  const {api}=wordpressAccess(connection);
  const post = await requestWordPress(connection, `${api}/posts/${postId}?force=false`, {method:'DELETE'}, fetchImpl);
  if (post?.status !== 'trash') throw failure('WordPress n’a pas confirmé la mise à la corbeille.');
  return {id:postId,status:'trash'};
}

export async function restoreWordPressPost(connection, postId, fetchImpl = fetch) {
  if (!Number.isSafeInteger(postId) || postId < 1) throw failure('Référence WordPress invalide.', 400);
  const {api}=wordpressAccess(connection);
  const post=await requestWordPress(connection,`${api}/posts/${postId}`,{method:'POST',body:JSON.stringify({status:'publish'})},fetchImpl);
  if(post?.status!=='publish'||!post?.link?.startsWith(`https://${SITE}/`))throw failure('WordPress n’a pas confirmé la restauration.');
  return {id:postId,status:'publish',url:post.link};
}
