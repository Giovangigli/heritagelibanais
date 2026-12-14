import { env } from 'cloudflare:workers';
import { redirect } from 'next/navigation';
import { requireChatGPTUser } from '../../chatgpt-auth';
import { resolveStudioAccess } from '../../../lib/studio-access.mjs';
import StoryPromptForm from './story-prompt-form';

export const dynamic = 'force-dynamic';

export default async function EditorialSettings() {
  const user = await requireChatGPTUser('/setup/editorial');
  if (!resolveStudioAccess(env, user)?.canManageConnections) redirect('/setup');

  return (
    <main className="setup-shell">
      <h1>Réglages éditoriaux</h1>
      <h2>Création des récits</h2>
      <StoryPromptForm />
      <a href="/setup">Revenir aux réglages</a>
    </main>
  );
}
