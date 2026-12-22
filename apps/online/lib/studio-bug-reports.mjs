const repository = 'Giovangigli/heritage-libanais-wordpress';
const api = `https://api.github.com/repos/${repository}`;
const issueBase = `https://github.com/${repository}/issues`;

export function bugReportingAvailable(env, access) {
  return access.role !== 'personal' && Boolean(env.STUDIO_BUG_REPORTS_TOKEN?.trim());
}

export async function createStudioBugReport(input, token, fetchImpl, now = new Date()) {
  const invalid = (message) => Object.assign(new Error(message), {status:400});
  if (!input || typeof input !== 'object') throw invalid('Signalement illisible.');
  const {summary, description, context = ''} = input;
  if (typeof summary !== 'string' || !summary.trim() || summary.length > 120 || /[\r\n]/.test(summary)) {
    throw invalid('Renseignez un titre de 120 caractères au maximum.');
  }
  if (typeof description !== 'string' || !description.trim() || description.length > 2000 || typeof context !== 'string' || context.length > 1000) {
    throw invalid('Vérifiez la description et le contexte du signalement.');
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2026-03-10',
    'Content-Type': 'application/json',
    'User-Agent': 'Heritage-Libanais-Studio',
  };
  const github = (url, options = {}) => fetchImpl(url, {
    ...options, headers, redirect:'error', signal:AbortSignal.timeout(10000),
  });
  // Check visibility before every write, including if repository settings change.
  const repoResponse = await github(api);
  const repo = repoResponse.ok ? await repoResponse.json() : null;
  if (repo?.private !== true || repo?.full_name?.toLowerCase() !== repository.toLowerCase()) {
    throw Object.assign(new Error('Le registre GitHub privé n’est pas accessible. Contactez l’administration du Studio.'), {status:503});
  }
  const response = await github(`${api}/issues`, {
    method:'POST',
    body:JSON.stringify({
      title:`[Bug Studio] ${summary.trim()}`,
      body:`## Signalement\n${description.trim()}\n\n## Contexte technique\n${context.trim() || 'Non renseigné.'}\n\nDate de réception (UTC) : ${now.toISOString()}`,
    }),
  });
  if (!response.ok) {
    throw Object.assign(new Error('GitHub n’a pas confirmé le signalement. Vérifiez le registre avant de réessayer.'), {status:502});
  }
  const result = await response.json();
  if (!Number.isSafeInteger(result?.number) || result.number <= 0) {
    throw Object.assign(new Error('GitHub n’a pas confirmé le signalement. Vérifiez le registre avant de réessayer.'), {status:502});
  }
  return {number:result.number, url:`${issueBase}/${result.number}`};
}
