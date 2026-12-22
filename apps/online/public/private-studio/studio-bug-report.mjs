const $ = id => document.getElementById(id);
let lastCompositionError;

export function rememberCompositionError(error) {
  lastCompositionError = {
    time: new Date().toISOString(),
    message: String(error.message || '').slice(0, 400),
    diagnostic: error.diagnostic,
  };
  if ($('report-compose-bug')) $('report-compose-bug').hidden = false;
}

export function clearCompositionError() {
  lastCompositionError = undefined;
  if ($('report-compose-bug')) $('report-compose-bug').hidden = true;
}

export function setupBugReport() {
  const button = $('report-bug');
  const dialog = $('bug-report-dialog');
  if (!button || !dialog) return; // Compatible with a cached Studio page.
  const form = $('bug-report-form');
  const title = $('bug-report-summary');
  const description = $('bug-report-description');
  const context = $('bug-report-context');
  const status = $('bug-report-status');
  const submit = $('bug-report-submit');
  const copy = $('bug-report-copy');
  const manual = $('bug-report-manual');
  const result = $('bug-report-result');
  let sending = false;
  let sent = false;
  let modeChecked = false;
  let available = false;

  const report = () => ({summary:title.value.trim(), description:description.value.trim(), context:context.value.trim()});
  function feedback(message, error = false) {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('error', error);
  }
  function updateControls() {
    submit.disabled = sending || sent || !available;
    $('bug-report-close').disabled = sending;
    copy.hidden = manual.hidden = !modeChecked || available || sent;
    for (const field of [title, description, context]) field.readOnly = sending || sent;
  }
  async function checkMode() {
    modeChecked = false;
    available = false;
    updateControls();
    try {
      const response = await fetch('/api/bug-reports', {cache:'no-store',signal:AbortSignal.timeout(5000)});
      if (response.ok) available = (await response.json()).available === true;
    } catch { /* The manual GitHub workflow remains available. */ }
    modeChecked = true;
    if (!available) feedback('Le signalement direct est indisponible. Copiez le signalement puis créez le ticket sur GitHub.');
    updateControls();
  }
  const inlineButton = $('report-compose-bug');
  const openReport = () => {
    if (sending || dialog.open) return;
    if (sent) {
      form.reset();
      sent = false;
      result.hidden = true;
    }
    if (!title.value && !description.value && !context.value) {
      const area = document.querySelector('.studio-tabs [aria-current="page"]')?.textContent?.trim() || 'Studio';
      const recent = area === 'Récit' && lastCompositionError;
      const lines = [`Espace : ${area}`, `Date (UTC) : ${new Date().toISOString()}`, `Écran : ${window.innerWidth} × ${window.innerHeight}`, `Navigateur : ${navigator.userAgent}`];
      if (recent) {
        title.value = 'Génération d’aperçu';
        description.value = recent.message;
        lines.push(`Dernière erreur (UTC) : ${recent.time}`);
        const details = recent.diagnostic;
        if (details) {
          lines.push(`Étape : ${details.action}`, `Ticket n8n : ${details.ticket}`, `Code : ${details.code || 'inconnu'}`, `HTTP : ${details.status || 'indisponible'}`, `Durée : ${details.elapsedMs} ms`);
          if (details.startFailure) lines.push(`Échec au lancement : ${details.startFailure.code || 'inconnu'}, HTTP ${details.startFailure.status || 'indisponible'}`);
        }
      }
      context.value = lines.join('\n');
    }
    feedback('');
    dialog.showModal();
    void checkMode();
  };
  button.addEventListener('click', openReport);
  inlineButton?.addEventListener('click', openReport);
  $('bug-report-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {if (sending) event.preventDefault();});
  copy.addEventListener('click', async () => {
    if (!form.reportValidity()) return;
    const {summary,description:descriptionText,context:contextText} = report();
    try {
      await navigator.clipboard.writeText(`[Bug Studio] ${summary}\n\n## Signalement\n${descriptionText}\n\n## Contexte technique\n${contextText}`);
      feedback('Signalement copié. Ouvrez GitHub, renseignez le titre, puis collez le texte dans la description.');
    } catch {
      feedback('La copie automatique est indisponible. Sélectionnez le contenu du formulaire pour le copier.', true);
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending || sent || !available || !form.reportValidity()) return;
    sending = true;
    updateControls();
    feedback('Enregistrement du ticket…');
    try {
      const response = await fetch('/api/bug-reports', {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report()),signal:AbortSignal.timeout(25000),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !Number.isSafeInteger(payload.number)) throw new Error(payload.error || 'GitHub n’a pas confirmé le signalement.');
      result.href = payload.url;
      result.textContent = `Voir le ticket #${payload.number}`;
      result.hidden = false;
      sent = true;
      feedback(`Signalement enregistré sous le numéro #${payload.number}.`);
    } catch (error) {
      feedback(error instanceof TypeError || error.name === 'TimeoutError'
        ? 'GitHub n’a pas confirmé le signalement. Vérifiez le registre avant de réessayer.'
        : error.message, true);
    } finally {
      sending = false;
      updateControls();
    }
  });
  button.hidden = false;
}
