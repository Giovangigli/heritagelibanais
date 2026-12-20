import {EVENT_ICONS} from './studio-model.mjs';

const COLORS = Object.freeze({ ink: '#123C32', red: '#B82F2B', paper: '#F7F4EC', white: '#FFFDFA', mist: '#DCE8DF', line: '#C7CEC3' });
const SITE = 'https://heritage-libanais.fr';
const ASSETS = SITE + '/wp-content/themes/heritage-libanais/assets/mailing';
const DEFAULT_PICTOGRAM = '03-cedre';

const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
function httpsUrl(value, fallback) {
  try { const url = new URL(String(value)); return url.protocol === 'https:' ? url.href : fallback; }
  catch { return fallback; }
}
function paragraph(value) { return `<p style="margin:0 0 20px;color:${COLORS.ink};font:16px/1.55 Arial,sans-serif">${escapeHtml(value).replace(/\r?\n/g, '<br>')}</p>`; }
function row(label, value) {
  if (!value) return '';
  return `<tr><td style="padding:11px 0;border-top:1px solid ${COLORS.line};color:${COLORS.ink};font:700 11px/1.4 Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;width:115px;vertical-align:top">${escapeHtml(label)}</td><td style="padding:11px 0;border-top:1px solid ${COLORS.line};color:${COLORS.ink};font:15px/1.45 Arial,sans-serif">${escapeHtml(value)}</td></tr>`;
}
function button(label, href) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:28px 0"><tr><td bgcolor="${COLORS.ink}"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 20px;color:${COLORS.white};text-decoration:none;font:700 16px/20px Arial,sans-serif;mso-padding-alt:0"><!--[if mso]><i style="letter-spacing:20px;mso-font-width:-100%;mso-text-raise:21pt">&nbsp;</i><![endif]--><span style="mso-text-raise:10pt">${escapeHtml(label)} &nbsp;<span aria-hidden="true">&#x2197;&#xFE0E;</span></span><!--[if mso]><i style="letter-spacing:20px;mso-font-width:-100%">&nbsp;</i><![endif]--></a></td></tr></table>`;
}
function image(url, alt, credit) {
  if (!url) return '';
  const safe = httpsUrl(url, '');
  if (!safe) return '';
  return `<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt || '')}" width="560" style="display:block;width:100%;height:auto;border:0;background:${COLORS.mist}">${credit ? `<p style="margin:6px 0 22px;color:#5C675E;font:12px/1.4 Arial,sans-serif">${escapeHtml(credit)}</p>` : ''}`;
}
function shell(kicker, title, body, previewText, {eventNotice = false, subscription = true, pictogram, sectionLabel} = {}) {
  const section = sectionLabel || (eventNotice ? 'Nos rencontres' : 'La Newsletter');
  const icon = pictogram && Object.hasOwn(EVENT_ICONS, pictogram) ? pictogram : DEFAULT_PICTOGRAM;
  const unsubscribe = subscription && !eventNotice
    ? `<br><a href="{{ unsubscribe }}" style="color:${COLORS.ink}">Se désinscrire de la Newsletter</a>`
    : '';
  return `<!doctype html>
<html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${COLORS.paper};-webkit-text-size-adjust:100%">
<div aria-hidden="true" style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px">${escapeHtml(previewText)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${COLORS.paper}"><tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${COLORS.white}" style="width:100%;max-width:600px">
<tr><td bgcolor="${COLORS.ink}" style="padding:24px 20px;color:${COLORS.white}">
  <a href="${SITE}" style="color:${COLORS.white};text-decoration:none;font:600 18px/1.2 Georgia,serif"><img src="${ASSETS}/signature-vert.png" alt="Héritage Libanais" width="112" height="102" style="display:block;border:0;color:${COLORS.white}"></a>
  <p style="margin:12px 0 0;color:${COLORS.mist};font:700 12px/1.4 Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase">${section}</p>
</td></tr>
<tr><td style="padding:24px 20px 32px">
  <img src="${ASSETS}/${icon}.png" alt="" width="56" height="56" style="display:block;border:0;margin:0 0 16px">
  <p style="margin:0 0 8px;color:${COLORS.red};font:700 12px/1.4 Arial,sans-serif;letter-spacing:.09em;text-transform:uppercase">${escapeHtml(kicker)}</p>
  <h1 style="margin:0 0 24px;color:${COLORS.ink};font:600 32px/1.15 Georgia,serif;overflow-wrap:break-word">${escapeHtml(title)}</h1>
  ${body}
</td></tr>
<tr><td bgcolor="${COLORS.mist}" style="padding:20px;color:${COLORS.ink};font:14px/1.6 Arial,sans-serif">
  <strong>Héritage Libanais</strong><br><a href="${SITE}" style="color:${COLORS.ink}">heritage-libanais.fr</a> · <a href="https://www.instagram.com/heritagelibanais/" style="color:${COLORS.ink}">Instagram</a>${unsubscribe}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}

export function renderWeeklyReportEmail({period, metrics, pages, note}) {
  const title = 'Le bilan de la semaine';
  const previewText = `Les chiffres d’Héritage Libanais · ${period}`;
  const heading = label => `<h2 style="margin:24px 0 12px;color:${COLORS.ink};font:600 22px/1.2 Georgia,serif">${escapeHtml(label)}</h2>`;
  const table = entries => `<table width="100%" cellspacing="0" cellpadding="0">${entries.map(({label, value}) => row(label, String(value))).join('')}</table>`;
  const body = table(metrics) + (pages.length ? heading('Pages les plus consultées') + table(pages) : '') + (note ? paragraph(note) : '');
  return {subject: `Héritage Libanais — bilan du ${period}`, previewText, html: shell(period, title, body, previewText, {subscription: false, sectionLabel: 'Bilan du site'})};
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
  parts.push(button('Lire le récit', url));
  if (input.sources) parts.push(`<p style="margin:0;color:#5C675E;font:12px/1.5 Arial,sans-serif">Sources et crédits : ${escapeHtml(input.sources)}</p>`);
  return { subject: String(input.subject || `À lire · ${title}`).trim(), previewText, html: shell('Récit en images', title, parts.join(''), previewText, {pictogram: input.pictogram}) };
}

export const EVENT_MAILS = Object.freeze({
  invitation: {
    label: 'Invitation', kicker: 'Vous êtes invité', audience: 'newsletter',
    intro: 'Nous avons le plaisir de vous inviter à cette rencontre. Retrouvez les informations pratiques et les modalités d’inscription ci-dessous.',
  },
  announcement: {
    label: 'Rencontre', kicker: 'Nos rencontres', audience: 'newsletter',
    intro: 'Nous vous annonçons une prochaine rencontre. Retrouvez la présentation et les informations pratiques sur notre site.',
  },
  follow_up: {
    label: 'Relance', kicker: 'Les inscriptions sont ouvertes', audience: 'newsletter_unregistered',
    intro: 'Vous souhaitez nous rejoindre ? Les inscriptions à cette rencontre sont ouvertes. Retrouvez les informations pratiques et réservez votre place.',
  },
  confirmation: {
    label: 'Inscription confirmée', kicker: 'Votre inscription est confirmée', audience: 'event_registrants',
    intro: 'Votre inscription à cette rencontre est confirmée. Retrouvez ci-dessous les informations utiles pour votre venue.',
  },
  rescheduled: {
    label: 'Nouvelle date', kicker: 'La date de la rencontre a changé', audience: 'event_registrants',
    intro: 'La date de la rencontre a changé. Voici la nouvelle date et les informations pratiques pour votre venue.',
  },
  reminder: {
    label: 'Rappel', kicker: 'Rappel de l’événement', audience: 'event_registrants',
    intro: 'Notre rencontre approche. Voici les informations pratiques pour préparer votre venue.',
  },
  thanks: {
    label: 'Merci pour votre inscription', kicker: 'Merci de vous être inscrit', audience: 'event_registrants',
    intro: 'Nous vous remercions de vous être inscrit à cette rencontre et de l’intérêt que vous portez aux activités d’Héritage Libanais.',
  },
});

export function renderEventEmail(input) {
  const title = String(input.title || '').trim();
  if (!title || !input.intro || !input.date || !input.url) throw new TypeError('Title, introduction, date and event URL are required.');
  const url = httpsUrl(input.url, ''); if (!url) throw new TypeError('The event URL must use HTTPS.');
  const model = EVENT_MAILS[input.purpose] || EVENT_MAILS.announcement;
  const eventNotice = model.audience === 'event_registrants';
  const signupUrl = !eventNotice && input.registrationUrl ? httpsUrl(input.registrationUrl, url) : null;
  const previewText = String(input.previewText || (eventNotice && input.purpose !== 'reminder' ? input.intro : `${input.date}${input.city ? ` · ${input.city}` : ''}`)).trim();
  const details = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:16px 0 0">${row('Date', input.date)}${row('Horaire', input.time)}${row('Lieu', input.venue)}${row('Ville', input.city)}${row('Tarif', input.price)}</table>`;
  const note = input.practicalNote ? paragraph(input.practicalNote) : '';
  const cover = image(input.imageUrl, input.imageAlt || title, input.imageCredit);
  const action = button(signupUrl ? 'S’inscrire' : 'Voir l’évènement', signupUrl || url);
  const body = paragraph(input.intro) + (input.past ? '' : details) + note + action + cover;
  return { subject: String(input.subject || `${model.label} · ${title} · ${input.date}`).trim(), previewText, html: shell(model.kicker, title, body, previewText, {eventNotice, pictogram: input.pictogram}) };
}

export function renderWelcomeTemplate() {
  const storyImage = '{% if params.STORY_IMAGE_URL %}<img src="{{ params.STORY_IMAGE_URL }}" alt="{{ params.STORY_IMAGE_ALT }}" width="560" style="display:block;width:100%;height:auto;border:0">{% endif %}';
  const story = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:26px 0;background:${COLORS.mist}"><tr><td style="padding:20px"><p style="margin:0 0 7px;color:${COLORS.red};font:700 11px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase">Le récit à la une</p><h2 style="margin:0;color:${COLORS.ink};font:600 23px/1.2 Georgia,serif">{{ params.STORY_TITLE }}</h2></td></tr><tr><td>${storyImage}</td></tr></table>${button('Lire le récit', '{{ params.STORY_URL }}')}`;
  const event = `{% if params.EVENT_URL %}<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:28px 0 0;border-top:1px solid #C7CEC3"><tr><td style="padding:20px 0 0"><p style="margin:0 0 7px;color:${COLORS.red};font:700 11px Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase">À venir</p><h2 style="margin:0 0 9px;color:${COLORS.ink};font:600 23px/1.2 Georgia,serif">{{ params.EVENT_TITLE }}</h2><p style="margin:0;color:${COLORS.ink};font:15px/1.5 Arial,sans-serif">{{ params.EVENT_DATE }}</p>${button('Voir l’évènement', '{{ params.EVENT_URL }}')}</td></tr></table>{% endif %}`;
  const body = paragraph('Merci de vous être inscrit à la Newsletter Héritage Libanais. Vous recevrez nos nouveaux récits et les annonces de rencontres.') + paragraph('Pour commencer, voici le récit à la une sur notre site.') + story + event;
  return {subject:'Bienvenue dans La Newsletter · Héritage Libanais',html:shell('Bienvenue', 'Une histoire à recevoir.', body, 'Votre inscription est confirmée. Découvrez notre dernier récit.')};
}

export function renderRegistrationTemplate() {
  const placeholderUrl = SITE + '/brevo-event-url/';
  const {html}=renderEventEmail({
    purpose:'confirmation',
    title:'{{ params.EVENT_TITLE }}',
    intro:EVENT_MAILS.confirmation.intro,
    date:'{{ params.EVENT_DATE }}',
    venue:'{{ params.EVENT_VENUE }}',
    url:placeholderUrl,
  });
  return html.replaceAll(placeholderUrl,'{{ params.EVENT_URL }}');
}

export function renderAutomationPreview(kind) {
  if (kind === 'welcome') return {
    subject: 'Bienvenue dans La Newsletter · Héritage Libanais',
    html: shell('Bienvenue', 'Une histoire à recevoir.', paragraph('Merci de vous être inscrit à la Newsletter Héritage Libanais. Vous recevrez nos nouveaux récits et les annonces de rencontres.') + button('Découvrir les récits', SITE + '/recits/'), 'Votre inscription est confirmée.'),
  };
  if (kind === 'registration') return renderEventEmail({
    purpose: 'confirmation',
    title: 'Rencontre Héritage Libanais',
    subject: 'Inscription confirmée · Rencontre Héritage Libanais',
    intro: 'Votre place est réservée. Retrouvez ci-dessous les informations utiles pour votre venue.',
    date: 'Date et heure de la rencontre',
    venue: 'Lieu et adresse de la rencontre',
    url: SITE + '/evenements/',
  });
  if (kind === 'unsubscribe') return {
    subject: 'Désinscription confirmée · La Newsletter',
    html: shell('La Newsletter', 'Votre désinscription est confirmée.', paragraph('Vous ne recevrez plus La Newsletter Héritage Libanais.'), 'Votre désinscription a été enregistrée.'),
  };
  throw new TypeError('Modèle inconnu.');
}

export function composeMail(post,input,flow){
  const purpose=flow?.purpose??(input.purpose||'announcement');
  const isEvent=post.type==='evenement';
  const model=EVENT_MAILS[purpose];
  const flowIntro={
    last_call:'Les inscriptions se terminent bientôt. Retrouvez les horaires, le lieu et les modalités d’inscription sur le site.',
    preparation:'Retrouvez les informations et les consignes utiles pour préparer votre venue à la rencontre.',
    last_reminder:'Nous vous attendons demain. Retrouvez ici le lieu, les horaires et les informations pratiques.',
  }[flow?.id];
  const defaultIntro=flowIntro || (isEvent && purpose==='invitation' ? post.intro : '') || (isEvent ? model.intro : post.intro || 'Découvrez notre nouveau récit sur le site d’Héritage Libanais.');
  const intro=input.intro?.trim()||defaultIntro;
  const common={title:post.title,intro,url:post.url,imageUrl:post.imageUrl,imageAlt:post.imageAlt,subject:input.subject?.trim(),previewText:input.previewText?.trim()};
  const email=isEvent?renderEventEmail({...common,date:post.date,past:post.past,venue:post.venue,registrationUrl:post.registrationUrl,pictogram:post.pictogram,purpose}):renderStoryEmail(common);
  return {email,intro};
}
