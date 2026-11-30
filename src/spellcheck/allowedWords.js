export const allowedWordsUrl = 'https://raw.githubusercontent.com/pvme/pvme-guides/master/.github/cspell/allow.txt';

export async function loadAllowedWords(fetchImpl = fetch) {
  const response = await fetchImpl(allowedWordsUrl, {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('PvME allowed-word list unavailable');
  const source = await response.text();
  if (!source.trim() || /^\s*</.test(source)) throw new Error('Invalid PvME allowed-word list');
  return source;
}
