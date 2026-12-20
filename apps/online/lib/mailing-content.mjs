const CATALOG_URL='https://heritage-libanais.fr/wp-json/heritage-libanais/v1/catalogue';
const POSTS_URL='https://heritage-libanais.fr/wp-json/wp/v2/posts?per_page=100&_fields=id,date,link,title,content';
const decode=value=>String(value||'').replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos|nbsp|hellip);/gi,(_,entity)=>{
  const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',hellip:'…'};
  if(entity[0]==='#')return String.fromCodePoint(parseInt(entity[1].toLowerCase()==='x'?entity.slice(2):entity.slice(1),entity[1].toLowerCase()==='x'?16:10));
  return named[entity.toLowerCase()]||_;
});
const plain=value=>decode(String(value||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ')).trim();
const publishedUrl=value=>{try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='heritage-libanais.fr'?u.href:'';}catch{return '';}};

function publicationImage(html) {
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    const attrs = new Map(Array.from(tag.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), ([, name, doubleQuoted, singleQuoted]) => [name.toLowerCase(), decode(doubleQuoted ?? singleQuoted)]));
    const attr = name => attrs.get(name) || '';
    if (/\b(?:logo|new-cover-mark)\b/i.test(attr('class')) || attr('aria-hidden') === 'true') continue;
    try {
      const url = new URL(attr('src'));
      if (url.protocol !== 'https:' || !/\.(?:png|jpe?g|gif|webp)$/i.test(url.pathname)) continue;
      return {imageUrl: url.href, imageAlt: attr('alt').trim()};
    } catch { /* Ignore relative or invalid image URLs. */ }
  }
  return {};
}

export function parsePublishedPosts(posts,now=Date.now(),{includePastEvents=false}={}){
  if(!Array.isArray(posts))throw new TypeError('Réponse WordPress invalide.');
  return posts.flatMap(post=>{
    const html=String(post?.content?.rendered||'');
    const type=html.includes('editorial-carousel')?'recit':html.includes('event-hero')?'evenement':null;
    const url=publishedUrl(post?.link),title=plain(post?.title?.rendered);
    if(!type||!url||!title||!Number.isSafeInteger(post?.id))return [];
    let eventDate='',date='';
    let registrationSource,registrationUrl,past,venue;
    if(type==='evenement'){
      const match=html.match(/<time\b[^>]*datetime=["']([^"']+)["']/i);
      eventDate=match?.[1]||'';
      const timestamp=Date.parse(eventDate);
      if(!Number.isFinite(timestamp))return [];
      past = timestamp <= now;
      if (past && !includePastEvents) return [];
      if (html.includes('studio-wordpress-registration')) {
        registrationSource = 'wordpress';
        registrationUrl = url + '#inscription';
      } else if (html.includes('studio-event-no-registration')) {
        registrationSource = 'none';
      } else if (html.includes('studio-native-registration')) {
        registrationSource = 'studio';
      } else {
        registrationSource = 'external';
        const link = html.match(/class=["']studio-event-button["']\s+href=["'](https?:\/\/[^"']+)["']/i)
          || html.match(/class=["'][^"']*event-practical[^"']*["'][^>]*>[\s\S]*?(https:\/\/[^<"'\s]+)/i);
        registrationUrl = link?.[1] ? decode(link[1]) : undefined;
      }
      const venueMatch = html.match(/<dt>Lieu<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i)
        || html.match(/<\/time>\s*<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/i);
      venue = plain(venueMatch?.[1]).slice(0,240);
      date=new Intl.DateTimeFormat('fr-FR',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/Paris'}).format(timestamp);
    }
    const introMatch=html.match(/class=["'][^"']*(?:new-slide-copy|event-story-copy)[^"']*["'][^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i);
    const intro=plain(introMatch?.[1]||'').slice(0,600);
    const pictogram = type === 'evenement' ? html.match(/\bstudio-event-icon-([a-z0-9-]+)(?=["'\s])/i)?.[1] : undefined;
    return [{id:post.id,type,title,url,publishedAt:post.date||'',intro,eventDate,date,...(type === 'evenement' ? {past,registrationSource,registrationUrl,pictogram,venue} : {}),...publicationImage(html)}];
  }).sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt));
}
function parseCatalogItem(item, now, includePastEvents) {
  const url = publishedUrl(item?.url);
  if (!url || !Number.isSafeInteger(item.id) || !item.id || !Number.isSafeInteger(item.wordpressId) ||
      item.wordpressId < 1 || typeof item.title !== 'string' || !item.title || !['recit','evenement'].includes(item.type)) {
    throw new Error('Une publication du catalogue WordPress est invalide.');
  }
  const publication = {
    id:item.id, type:item.type, url, title:item.title, publishedAt:item.publishedAt || '',
    intro:item.intro || '', eventDate:'', date:'', imageUrl:item.imageUrl || '', imageAlt:item.imageAlt || '',
  };
  if (item.type === 'recit') return publication;
  const time = Date.parse(item.eventDate);
  if (!Number.isFinite(time) || !['none','wordpress','studio','external'].includes(item.registrationSource)) {
    throw new Error('Un événement du catalogue WordPress est invalide.');
  }
  if (time <= now && !includePastEvents) return null;
  return {
    ...publication, eventDate:item.eventDate, past:time <= now,
    date:new Intl.DateTimeFormat('fr-FR',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/Paris'}).format(time),
    registrationSource:item.registrationSource, registrationUrl:item.registrationUrl || undefined,
    pictogram:item.pictogram || undefined, venue:item.venue || '',
  };
}

async function fetchLegacyPosts(fetchImpl, options, now, includePastEvents) {
  const entries = [];
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const response = await fetchImpl(POSTS_URL + '&page=' + page, options);
    if (!response.ok) throw new Error('Le catalogue du site est momentanément indisponible.');
    if (page === 1) {
      const total = Number(response.headers.get('x-wp-totalpages'));
      if (Number.isSafeInteger(total) && total > 1) pages = total;
    }
    entries.push(...parsePublishedPosts(await response.json(), now, { includePastEvents }));
  }
  return entries;
}

export async function fetchPublishedContent(fetchImpl=fetch,{includePastEvents=false}={}){
  const options = {cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(10000)};
  const now = Date.now();
  const publications = new Map();
  let before = 0;
  do {
    const url = new URL(CATALOG_URL);
    if (before) url.searchParams.set('before', String(before));
    const response = await fetchImpl(url.href, options);
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      if (!before && response.status === 404 && error?.code === 'rest_no_route') {
        const legacy = await fetchLegacyPosts(fetchImpl, options, now, includePastEvents);
        return legacy.sort((a,b) => b.publishedAt.localeCompare(a.publishedAt));
      }
      throw new Error('Le catalogue du site est momentanément indisponible.');
    }
    const payload = await response.json();
    const next = payload?.nextBeforeId;
    if (payload?.version !== 1 || !Array.isArray(payload.items) ||
        (next !== null && (!Number.isSafeInteger(next) || next < 1 || (before && next >= before)))) {
      throw new Error('La pagination du catalogue WordPress est invalide.');
    }
    for (const raw of payload.items) {
      const item = parseCatalogItem(raw, now, includePastEvents);
      if (item) publications.set(item.id, item);
    }
    before = next;
  } while (before);
  return [...publications.values()].sort((a,b) => b.publishedAt.localeCompare(a.publishedAt));
}
