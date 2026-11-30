import nspell from 'nspell';
import { createSpellchecker } from './check.js';
import { loadAllowedWords } from './allowedWords.js';

// Keep the full British dictionary as separate, replaceable static assets.
// Fetches are from this app's own origin; guide text stays in the worker.
const dictionaryReady = Promise.all(['en_GB.aff', 'en_GB.dic'].map(async file => {
  const response = await fetch(`${import.meta.env.BASE_URL}spellcheck/${file}`);
  if (!response.ok) throw new Error('British English dictionary unavailable');
  return response.text();
}));
// Wait for GitHub's current list before checking prose, so PvME terms are
// never temporarily flagged while the list loads. There is no bundled copy.
const checkerReady = Promise.all([dictionaryReady, loadAllowedWords()])
  .then(([[aff, dic], allowed]) => createSpellchecker(nspell(aff, dic), allowed))
  .catch(() => null);
self.onmessage = async ({ data }) => {
  try {
    const checker = await checkerReady;
    if (!checker) throw new Error('British English dictionary unavailable');
    self.postMessage({ revision: data.revision, ranges: checker.check(data.source) });
  } catch {
    self.postMessage({ failed: true });
  }
};

