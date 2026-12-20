import {redirect} from 'next/navigation';
import {env} from 'cloudflare:workers';
import {requireChatGPTUser} from './chatgpt-auth';
import {resolveStudioAccess} from '../lib/studio-access.mjs';
export const dynamic = 'force-dynamic';
export default async function Home() {
  const user = await requireChatGPTUser('/');
  if (!resolveStudioAccess(env, user)) {
    return <main className="setup-shell"><p>Ce compte n’a pas accès au Studio privé.</p></main>;
  }
  redirect('/private-studio/studio-publication.html');
}
