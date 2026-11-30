export function reviewDescription(body = '') {
  // Editor-generated PRs include submission metadata around the contributor's notes.
  const summary = body.match(/(?:^|\n)Update summaries:\s*\n([\s\S]*?)(?=\n\s*This automated submission|$)/i)?.[1]?.trim();
  return summary || body.trim();
}
