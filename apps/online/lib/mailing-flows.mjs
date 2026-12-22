const parisDay = new Intl.DateTimeFormat('fr-CA', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
});

export const DEFAULT_FLOW_RULES = Object.freeze({
  firstFollowUp: 7,
  lastCall: 14,
  lastCallHours: 48,
  preparation: 0,
  reminder: 7,
  lastReminder: 1,
  thanks: 0,
});

export const FLOW_FIELDS = Object.freeze([
  {key:'firstFollowUp', label:'Première relance après l’annonce (jours)', max:60},
  {key:'lastCall', label:'Dernier appel après l’annonce (jours)', max:60},
  {key:'lastCallHours', label:'Délai minimal entre le dernier appel et l’événement (heures)', max:720, min:1},
  {key:'preparation', label:'Préparation avant l’événement (jours)', max:60},
  {key:'reminder', label:'Rappel avant l’événement (jours)', max:60},
  {key:'lastReminder', label:'Dernier rappel avant l’événement (jours)', max:60},
  {key:'thanks', label:'Remerciement après l’événement (jours)', max:30},
]);

export function validateFlowRules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const rules = {};
  for (const {key, min=0, max} of FLOW_FIELDS) {
    if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max) return null;
    rules[key] = input[key];
  }
  if (rules.firstFollowUp && rules.lastCall && rules.firstFollowUp >= rules.lastCall) return null;
  const reminders = [rules.preparation, rules.reminder, rules.lastReminder].filter(Boolean);
  if (reminders.some((days,index) => index > 0 && days >= reminders[index-1])) return null;
  return rules;
}

function relativeParisDay(timestamp, days) {
  const date = new Date(parisDay.format(timestamp) + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const accepted = new Set(['scheduled','submitted']);

export function publicationFlow(post, rules, jobs, now=Date.now(), dates=new Map()) {
  const today = parisDay.format(now);
  const eventTime = Date.parse(post.eventDate);
  const canRegister = Boolean(post.registrationSource && post.registrationSource !== 'none');
  const event = post.type === 'evenement';
  const eventAt = event ? new Date(eventTime).toISOString() : null;
  const announcements=jobs.filter(job => job.flowStep === 'event_announcement' ||
    (!job.flowStep && ['announcement','invitation'].includes(job.purpose)));
  const announcement = announcements.filter(job => accepted.has(job.status))
    .sort((a,b) => a.createdAt.localeCompare(b.createdAt))[0];
  const announcedAt = announcement?.submittedAt ??
    announcement?.batches?.map(batch => batch.scheduledAt).filter(Boolean).sort().at(-1) ??
    announcement?.createdAt;
  const stateOf = (id, status, date, detail, config={}) => {
    const {minimumHours, registrationsOpen=false, purpose='announcement', audience='newsletter', existing}=config;
    const movedDate=dates.get(id);
    if(movedDate&&['ready','upcoming'].includes(status)){
      date=movedDate;
      const outsideWindow=event&&(
        purpose==='thanks' ? date<relativeParisDay(eventTime,0)
          : date>=relativeParisDay(eventTime,0)||date>relativeParisDay(eventTime-(minimumHours??0)*3600000,0)
      );
      status=outsideWindow?'skipped':date>today?'upcoming':event&&date<today?'skipped':'ready';
      if(outsideWindow)detail='La date choisie est hors de la fenêtre d’envoi.';
    }
    const job=jobs.find(job => job.flowStep === id) ?? existing;
    if (job) {
      status = job.status==='approved'?'approved':accepted.has(job.status) ? 'submitted' : 'review';
      if(job.approval?.at)date=parisDay.format(new Date(job.approval.at));
      detail = status==='approved'?'Validé · envoi automatique à 10 h.':status === 'submitted' ? 'Pris en charge par Brevo.' : 'Vérifier cette demande avant tout nouvel envoi.';
    }
    return {id,status,date,detail,purpose,audience,registrationsOpen,minimumHours,eventAt};
  };
  if (!event) {
    return [stateOf('story', 'ready', null, 'Un e-mail par publication.', {
      existing:jobs.find(job => !job.flowStep && job.purpose === 'announcement'),
    })];
  }

  const stages = [stateOf('event_announcement', eventTime > now && canRegister ? 'ready' : 'skipped', null,
    !canRegister ? 'L’événement ne propose pas d’inscription.' : eventTime <= now ? 'L’événement a déjà commencé.' : 'Vérifier que les inscriptions sont ouvertes.',
    {registrationsOpen:true, existing:announcement??announcements[0]})];

  for (const [id, days, minimumHours] of [
    ['first_follow_up', rules.firstFollowUp, 0],
    ['last_call', rules.lastCall, rules.lastCallHours],
  ]) {
    const date=days && announcedAt ? dates.get(id) ?? relativeParisDay(Date.parse(announcedAt),days) : null;
    let status='waiting', detail='En attente de l’annonce.';
    if (!days) {status='disabled';detail='Désactivé dans les réglages.';}
    else if (!canRegister || eventTime<=now || eventTime-now < minimumHours*3600000 || (date && date<today)) {
      status='skipped';detail='La fenêtre d’envoi est passée ou les inscriptions sont indisponibles.';
    } else if (date === today) {status='ready';detail='Vérifier les places et l’ouverture des inscriptions.';}
    else if (date) {
      const latestDay=relativeParisDay(eventTime-minimumHours*3600000,0);
      status=date>latestDay?'skipped':'upcoming';
      detail=status==='skipped'?'Le calendrier de l’événement ne permet pas cette relance.':'Abonnés hors inscrits.';
    }
    stages.push(stateOf(id,status,date,detail,{
      minimumHours, registrationsOpen:true, purpose:'follow_up', audience:'newsletter_unregistered',
    }));
  }

  stages.push({id:'registration', status:'external', date:null,
    detail:'Confirmation individuelle au moment de l’inscription, selon le formulaire utilisé.'});
  const previousDate=jobs.some(job=>accepted.has(job.status)&&job.eventAt&&job.eventAt!==eventAt);
  if(previousDate&&canRegister){
    const id='rescheduled:'+eventAt;
    stages.push(stateOf(id,eventTime>now?'ready':'skipped',null,'Prévenir les inscrits de la nouvelle date.',{
      purpose:'rescheduled',audience:'event_registrants',
    }));
  }
  for (const [id, days, purpose] of [
    ['preparation', -rules.preparation, 'reminder'],
    ['reminder', -rules.reminder, 'reminder'],
    ['last_reminder', -rules.lastReminder, 'reminder'],
    ['thanks', rules.thanks, 'thanks'],
  ]) {
    const date=days ? dates.get(id) ?? relativeParisDay(eventTime,days) : null;
    const status=!date?'disabled':!canRegister||date<today?'skipped':date===today?'ready':'upcoming';
    const detail={disabled:'Désactivé dans les réglages.',skipped:'Fenêtre passée ou liste d’inscrits indisponible.',
      ready:'Inscrits actuellement confirmés.',upcoming:'Inscrits actuellement confirmés.'}[status];
    stages.push(stateOf(id,status,date,detail,{purpose,audience:'event_registrants'}));
  }
  return stages;
}
