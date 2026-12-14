'use client';

import { useEffect, useState } from 'react';
import { STORY_EDITORIAL_INSTRUCTION } from '../../../public/private-studio/composition-v2.mjs';

async function readPrompt(response: Response) {
  const result: unknown = await response.json();
  if (typeof result === 'object' && result !== null) {
    if (response.ok && 'prompt' in result && typeof result.prompt === 'string') return result.prompt;
    if ('error' in result && typeof result.error === 'string') throw new Error(result.error);
  }
  throw new Error('Le réglage du prompt est momentanément indisponible.');
}

export default function StoryPromptForm() {
  const [prompt, setPrompt] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('Chargement du prompt…');

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/story-settings', { signal: controller.signal });
        const value = await readPrompt(response);
        if (controller.signal.aborted) return;
        setPrompt(value);
        setLoaded(true);
        setMessage('');
      } catch {
        if (!controller.signal.aborted) setMessage('Le prompt est indisponible. Rechargez les réglages pour réessayer.');
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!loaded || saving) return;
    setSaving(true);
    setMessage('Enregistrement…');
    try {
      const response = await fetch('/api/story-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      setPrompt(await readPrompt(response));
      setMessage('Prompt enregistré pour les prochaines créations.');
    } catch (error) {
      setMessage(error instanceof Error && error.message ? error.message : 'Le prompt n’a pas pu être enregistré.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save}>
      <label htmlFor="story-prompt">Prompt éditorial</label>
      <p id="story-prompt-help">Ces consignes de rédaction et de découpage s’appliquent aux prochains aperçus de récit de cet espace.</p>
      <textarea id="story-prompt" rows={10} maxLength={4000} value={prompt} disabled={!loaded || saving}
        aria-describedby="story-prompt-help" onChange={event => { setPrompt(event.target.value); setMessage(''); }} />
      <button type="submit" disabled={!loaded || saving}>Enregistrer le prompt</button>
      <button type="button" className="setup-secondary" disabled={!loaded || saving}
        onClick={() => { setPrompt(STORY_EDITORIAL_INSTRUCTION); setMessage('Enregistrez pour appliquer le prompt par défaut.'); }}>
        Rétablir le prompt par défaut
      </button>
      <p role="status">{message}</p>
    </form>
  );
}
