const COLORS = Object.freeze({ ink: '#123C32', green: '#1B5A45', red: '#B82F2B', paper: '#F7F4EC', sand: '#E6DDCB', mist: '#DCE8DF' });
const SITE = 'https://heritage-libanais.fr';

const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
function httpsUrl(value, fallback) {
  try { const url = new URL(String(value)); return url.protocol === 'https:' ? url.href : fallback; }
  catch { return fallback; }
}
const SIGNATURE = SITE + '/wp-content/themes/heritage-libanais/assets/signature-vert.png';
const TYPE = 'Arial,sans-serif';
const HEADINGS = 'Georgia,serif';
const WHITE = '#FFFDFA';
const BORDER = '#C7CEC3';
function paragraph(value) { return `<p style="margin:0 0 20px;color:${COLORS.ink};font:16px/1.6 ${TYPE}">${escapeHtml(value).replace(/\r?\n/g, '<br>')}</p>`; }
function row(label, value) {
  if (!value) return '';
  return `<tr><th scope="row" width="82" align="left" valign="top" style="padding:10px 12px 10px 0;border-top:1px solid ${BORDER};color:${COLORS.ink};font:700 13px/1.4 ${TYPE}">${escapeHtml(label)}</th><td style="padding:10px 0;border-top:1px solid ${BORDER};color:${COLORS.ink};font:15px/1.45 ${TYPE}">${escapeHtml(value)}</td></tr>`;
}
function button(label, href) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0"><tr><td bgcolor="${COLORS.ink}" style="mso-padding-alt:13px 20px"><a href="${escapeHtml(href)}" style="display:inline-block;padding:13px 20px;color:${WHITE};text-decoration:none;font:700 15px/1.3 ${TYPE}">${escapeHtml(label)} &nbsp;&#x2197;&#xFE0E;</a></td></tr></table>`;
}
function imageMarkup(url, alt, credit) {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px"><tr><td bgcolor="${COLORS.mist}"><img src="${escapeHtml(url)}" alt="${escapeHtml(alt || '')}" width="552" style="display:block;width:100%;max-width:552px;height:auto;border:0;color:${COLORS.ink};font:15px/1.4 ${TYPE}"></td></tr>${credit ? `<tr><td style="padding-top:6px;color:#526357;font:12px/1.5 ${TYPE}">${escapeHtml(credit)}</td></tr>` : ''}</table>`;
}
function image(url, alt, credit) {
  const safe = httpsUrl(url, '');
  return safe ? imageMarkup(safe, alt, credit) : '';
}

function shell(kicker, title, body, previewText, {channel = 'La Newsletter', marketing = true} = {}) {
  const unsubscribe = marketing ? `<br><a href="{{ unsubscribe }}" style="color:${COLORS.ink}">Se désinscrire de la Newsletter</a>` : '';
  return `<!doctype html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>@media only screen and (max-width:480px){.shell-pad{padding-left:0!important;padding-right:0!important}.content-pad{padding-left:20px!important;padding-right:20px!important}.email-title{font-size:30px!important}}</style></head>
<body bgcolor="${COLORS.paper}" style="margin:0;padding:0;background:${COLORS.paper};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(previewText)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${COLORS.paper}"><tr><td class="shell-pad" align="center" style="padding:20px 12px">
<!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${WHITE}" style="max-width:600px">
<tr><td align="center" bgcolor="${COLORS.ink}" style="padding:24px;background:${COLORS.ink};color:${WHITE}">
  <a href="${SITE}" style="color:${WHITE};text-decoration:none"><img src="${SIGNATURE}" width="112" height="102" alt="Héritage Libanais" style="display:block;width:112px;height:102px;border:0;margin:0 auto;color:${WHITE};font:16px/1.2 ${TYPE}"></a>
  <div style="margin-top:9px;color:${COLORS.mist};font:700 12px/1.4 ${TYPE};letter-spacing:.13em;text-transform:uppercase">${escapeHtml(channel)}</div>
</td></tr>
<tr><td class="content-pad" bgcolor="${WHITE}" style="padding:30px 24px 32px">
  <p style="margin:0 0 10px;color:${COLORS.red};font:700 12px/1.4 ${TYPE};letter-spacing:.11em;text-transform:uppercase">${escapeHtml(kicker)}</p>
  <h1 class="email-title" style="margin:0 0 22px;color:${COLORS.ink};font:700 36px/1.15 ${HEADINGS};overflow-wrap:anywhere">${escapeHtml(title)}</h1>${body}
</td></tr>
<tr><td class="content-pad" bgcolor="${COLORS.mist}" style="padding:20px 24px;background:${COLORS.mist};color:${COLORS.ink};font:14px/1.7 ${TYPE}">
<strong>Héritage Libanais</strong><br><a href="${SITE}" style="color:${COLORS.ink}">heritage-libanais.fr</a> · <a href="https://www.instagram.com/heritagelibanais/" style="color:${COLORS.ink}">Instagram</a>${unsubscribe}
</td></tr></table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}

export function renderStoryEmail(input) {
  const title = String(input.title || '').trim();
  if (!title || !input.intro || !input.url) throw new TypeError('Title, introduction and article URL are required.');
  const url = httpsUrl(input.url, ''); if (!url) throw new TypeError('The article URL must use HTTPS.');
  const previewText = String(input.previewText || input.intro).trim();
  const parts = [image(input.imageUrl, input.imageAlt || title, input.imageCredit), paragraph(input.intro)];
  for (const item of (input.sections || []).slice(0, 3)) {
    if (!item?.title || !item?.text) continue;
    parts.push(`<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 15px;background:${COLORS.mist}"><tr><td style="padding:18px"><h2 style="margin:0 0 8px;color:${COLORS.ink};font:600 22px/1.2 Georgia,serif">${escapeHtml(item.title)}</h2>${paragraph(item.text)}</td></tr></table>`);
  }
  parts.push(button('Voir le récit', url));
  if (input.sources) parts.push(`<p style="margin:0;color:#5C675E;font:12px/1.5 Arial,sans-serif">Sources et crédits : ${escapeHtml(input.sources)}</p>`);
  return { subject: String(input.subject || `À lire · ${title}`).trim(), previewText, html: shell('Récit en images', title, parts.join(''), previewText) };
}

export const EVENT_MAILS = Object.freeze({
  invitation: {
    label: 'Invitation', cta: 'Réserver une place', kicker: 'Vous êtes invité', audience: 'newsletter',
    intro: 'Nous avons le plaisir de vous inviter à cette rencontre. Retrouvez les informations pratiques et les modalités d’inscription ci-dessous.',
  },
  announcement: {
    label: 'Rencontre', cta: 'Découvrir la rencontre', kicker: 'Nos rencontres', audience: 'newsletter',
    intro: 'Nous vous annonçons une prochaine rencontre. Retrouvez la présentation et les informations pratiques sur notre site.',
  },
  follow_up: {
    label: 'Relance', cta: 'Réserver une place', kicker: 'Les inscriptions sont ouvertes', audience: 'newsletter_unregistered',
    intro: 'Vous souhaitez nous rejoindre ? Les inscriptions à cette rencontre sont ouvertes. Retrouvez les informations pratiques et réservez votre place.',
  },
  confirmation: {
    label: 'Inscription confirmée', cta: 'Préparer ma venue', kicker: 'Votre inscription est confirmée', audience: 'event_registrants',
    intro: 'Votre inscription à cette rencontre est confirmée. Retrouvez ci-dessous les informations utiles pour votre venue.',
  },
  reminder: {
    label: 'Rappel', cta: 'Voir les informations pratiques', kicker: 'Rappel de l’événement', audience: 'event_registrants',
    intro: 'Notre rencontre approche. Voici les informations pratiques pour préparer votre venue.',
  },
  thanks: {
    label: 'Merci pour votre inscription', cta: 'Revoir la rencontre', kicker: 'Merci pour votre intérêt', audience: 'event_registrants',
    intro: 'Merci de vous être inscrit à cette rencontre. Vous pouvez retrouver sa présentation sur notre site.',
  },
});

export function renderEventEmail(input) {
  const title = String(input.title || '').trim();
  if (!title || !input.intro || !input.date || !input.url) throw new TypeError('Title, introduction, date and event URL are required.');
  const url = httpsUrl(input.url, ''); if (!url) throw new TypeError('The event URL must use HTTPS.');
  const model = EVENT_MAILS[input.purpose] || EVENT_MAILS.announcement;
  const eventNotice = model.audience === 'event_registrants';
  const signup = ['invitation','follow_up'].includes(input.purpose);
  const ctaUrl = signup && input.registrationUrl ? httpsUrl(input.registrationUrl, url) : url;
  const cta = signup && ctaUrl === url ? 'Voir l’événement' : model.cta;
  const previewText = String(input.previewText || (eventNotice && input.purpose !== 'reminder' ? input.intro : `${input.date}${input.city ? ` · ${input.city}` : ''}`)).trim();
  const facts = [['Date',input.date],['Horaire',input.time],['Lieu',input.venue],['Adresse',input.address],['Ville',input.city],['Tarif',input.price]];
  const showFacts = !input.past && input.purpose !== 'thanks';
  const details = showFacts ? `<table width="100%" cellspacing="0" cellpadding="0" style="margin:16px 0 0">${facts.map(([label,value])=>row(label,value)).join('')}</table>` : '';
  const body = image(input.imageUrl, input.imageAlt || title, input.imageCredit) + paragraph(input.intro) + details
    + (input.practicalNote ? paragraph(input.practicalNote) : '') + button(cta, ctaUrl);
  const textContent = [title, input.intro, ...(showFacts ? facts.filter(([,value])=>value).map(([label,value])=>`${label} : ${value}`) : []), input.practicalNote, `${cta} : ${ctaUrl}`].filter(Boolean).join('\n\n');
  return {
    subject: String(input.subject || `${model.label} · ${title} · ${input.date}`).trim(), previewText, textContent,
    html: shell(model.kicker, title, body, previewText, {channel: 'Nos rencontres', marketing: !eventNotice}),
  };
}

function welcomeSection(kicker, item, cta, photo) {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:24px 0 14px;border-top:1px solid ${BORDER}"><tr><td style="padding-top:18px">
  <p style="margin:0 0 8px;color:${COLORS.red};font:700 12px/1.4 ${TYPE};text-transform:uppercase;letter-spacing:.1em">${kicker}</p>
  <h2 style="margin:0 0 14px;color:${COLORS.ink};font:600 24px/1.2 ${HEADINGS}">${escapeHtml(item.title)}</h2>
  ${photo}${item.date ? paragraph(item.date) : ''}${button(cta,item.url)}</td></tr></table>`;
}
function welcome(story, event) {
  const previewText='Votre inscription est confirmée. Découvrez notre dernier récit.';
  const intro=paragraph('Merci de vous être inscrit à La Newsletter Héritage Libanais. Vous recevrez nos nouveaux récits et les annonces de rencontres.');
  const latest=welcomeSection('Le dernier récit',story,'Lire le récit',story.photo);
  return {subject:'Bienvenue dans La Newsletter · Héritage Libanais',previewText,
    html:shell('Bienvenue','Bienvenue dans La Newsletter',intro+latest+event,previewText)};
}

export function renderWelcomeTemplate() {
  const story={title:'{{ params.STORY_TITLE }}',url:'{{ params.STORY_URL }}',
    photo:`{% if params.STORY_IMAGE_URL %}${imageMarkup('{{ params.STORY_IMAGE_URL }}','{{ params.STORY_IMAGE_ALT }}')}{% endif %}`};
  const event={title:'{{ params.EVENT_TITLE }}',url:'{{ params.EVENT_URL }}',date:'{{ params.EVENT_DATE }}'};
  const photo=`{% if params.EVENT_IMAGE_URL %}${imageMarkup('{{ params.EVENT_IMAGE_URL }}','{{ params.EVENT_IMAGE_ALT }}')}{% endif %}`;
  return welcome(story,`{% if params.EVENT_URL %}${welcomeSection('À venir',event,'Voir l’événement',photo)}{% endif %}`);
}

export function renderOptInTemplate(confirmationUrl = '{{ params.DOI }}') {
  const subject='Confirmez votre inscription à La Newsletter';
  const previewText='Un clic suffit pour valider votre inscription.';
  const body=paragraph('Vous avez demandé à recevoir les nouveaux récits et les annonces de rencontres d’Héritage Libanais. Confirmez votre adresse pour terminer votre inscription.')
    +button('Confirmer mon inscription',confirmationUrl)+paragraph('Si vous n’êtes pas à l’origine de cette demande, vous pouvez ignorer ce message.');
  return {subject,previewText,html:shell('Inscription',subject,body,previewText,{marketing:false})};
}

export function renderAutomationPreview(kind, posts = []) {
  if (kind === 'welcome') {
    const story=posts.find(post=>post.type==='recit') || {title:'Découvrez nos récits',url:SITE+'/recits/'};
    const event=posts.filter(post=>post.type==='evenement'&&!post.past).sort((a,b)=>Date.parse(a.eventDate)-Date.parse(b.eventDate))[0];
    const section=event ? welcomeSection('À venir',event,'Voir l’événement',image(event.imageUrl,event.imageAlt,event.imageCredit)) : '';
    return welcome({...story,photo:image(story.imageUrl,story.imageAlt,story.imageCredit)},section);
  }
  if (kind === 'opt_in') return renderOptInTemplate(SITE+'/newsletter/');
  if (kind === 'registration') {
    const event=posts.find(post=>post.type==='evenement'&&!post.past&&post.registrationSource!=='none') ||
      {title:'Rencontre Héritage Libanais',date:'Date et heure de la rencontre',venue:'Lieu et adresse de la rencontre',url:SITE+'/evenements/'};
    return renderEventEmail({...event,purpose:'confirmation',intro:EVENT_MAILS.confirmation.intro});
  }
  if (kind === 'unsubscribe') {
    const subject='Désinscription confirmée · La Newsletter';
    const previewText='Votre désinscription a été enregistrée.';
    return {subject,previewText,html:shell('La Newsletter','Votre désinscription est confirmée',
      paragraph('Votre adresse a été retirée de la liste de diffusion de La Newsletter Héritage Libanais.'),previewText,{marketing:false})};
  }
  throw new TypeError('Modèle inconnu.');
}
