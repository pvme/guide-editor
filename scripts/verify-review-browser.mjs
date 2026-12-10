// Local-only review UI regression. All GitHub/API requests are intercepted.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import svelteConfig from '../svelte.config.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const server = await createServer({ configFile: false, envFile: false, base: '/guide-editor/',
  plugins: [tailwindcss(), svelte(svelteConfig)], server: { host: '127.0.0.1', port: 5189, strictPort: true } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ headless: true,
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const pr = { number: 9511, title: 'Update edimmu.txt', author: 'contributor', headOwner: 'contributor',
    headRepo: 'pvme-guides', headBranch: 'update', headSha: 'a'.repeat(40), draft: false,
    url: 'https://github.com/pvme/pvme-guides/pull/9511',
    body: 'Submitted from the PvME Guide Editor.\n\nUpdate summaries:\n1. Update dungeoneering requirement from 115 to 92 following the late game rebalance update\n\nThis automated submission updates one existing guide file only.' };
  const file = { path: 'slayer/edimmu.txt', status: 'modified', additions: 1, deletions: 1, editable: true,
    baseContent: '__Edimmu__\r\nRequires 115 Dungeoneering\nUnchanged context\n',
    headContent: '__Edimmu__\r\nRequires 92 Dungeoneering\nUnchanged context\n' };
  let releasePulls;
  const pullsResponseReady = new Promise(resolve => { releasePulls = resolve; });
  let returnEmptyPulls = false;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.includes('/api/guide-pr/')) {
      assert.equal(route.request().method(), 'GET');
      if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user: {
        provider: 'github', githubId: '123', githubLogin: 'contributor', canReviewPrs: true, csrfToken: 'test-csrf' } } });
      if (url.pathname.endsWith('/reviews/pulls')) {
        await pullsResponseReady;
        return route.fulfill({ json: { pulls: returnEmptyPulls ? [] : [{ ...pr, guideFiles: [file] }] } });
      }
      if (url.pathname.endsWith('/reviews/pulls/9511')) return route.fulfill({ json: {
        pr, files: [file], otherFiles: [], checks: { state: 'passing', checkRuns: [], statuses: [] } } });
      throw new Error(`Unexpected API read ${url.pathname}`);
    }
    if (url.hostname === '127.0.0.1') return route.continue();
    return route.fulfill({ json: /channels|roles|users/.test(url.pathname) ? [] : {} });
  });
  await page.goto('http://127.0.0.1:5189/guide-editor/');
  await page.getByRole('button', { name: 'Review PRs', exact: true }).click();
  await page.getByText('Loading pull requests', { exact: true }).waitFor();
  assert.equal(await page.getByText('No open guide PRs found.', { exact: true }).isVisible(), false);
  assert.equal(await page.getByRole('button', { name: 'Loading', exact: true }).isDisabled(), true);
  releasePulls();
  await page.getByRole('button', { name: /#9511 Update edimmu/ }).click();
  assert.equal(await page.getByText('Loading pull requests', { exact: true }).isVisible(), false);
  await page.getByRole('heading', { name: 'What changed' }).waitFor();
  assert.match(await page.locator('.modal-content').innerText(), /Update dungeoneering requirement from 115 to 92/);
  assert.equal(await page.getByText('Submitted from the PvME Guide Editor.', { exact: false }).isVisible(), false);
  await mkdir('.tmp', { recursive: true });
  await page.screenshot({ path: '.tmp/review-description.png' });
  await page.getByRole('button', { name: 'Edit in editor' }).click();
  await page.locator('.cm-review-added').waitFor();
  assert.match(await page.locator('.cm-review-added').innerText(), /92 Dungeoneering/);
  assert.match(await page.locator('.cm-review-removed').innerText(), /115 Dungeoneering/);
  assert.match(await page.getByLabel('PR diff summary').innerText(), /\+1 added/);
  const readText = () => page.evaluate(async () => {
    const { EditorView } = await import('/guide-editor/node_modules/@codemirror/view/dist/index.js');
    return EditorView.findFromDOM(document.querySelector('.cm-editor')).state.doc.toString();
  });
  assert.equal(await readText(), file.headContent);
  await page.screenshot({ path: '.tmp/review-diff.png' });
  await page.evaluate(async () => {
    const { EditorView } = await import('/guide-editor/node_modules/@codemirror/view/dist/index.js');
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor'));
    const from = view.state.doc.toString().indexOf('92');
    view.dispatch({ changes: { from, to: from + 2, insert: '93' } });
  });
  assert.match(await page.locator('.cm-review-added').innerText(), /93 Dungeoneering/);
  assert.match(await page.locator('.cm-review-removed').innerText(), /115 Dungeoneering/);
  assert.equal(await readText(), file.headContent.replace('92', '93'));
  await page.evaluate(async () => {
    const stores = await import('/guide-editor/src/stores.js');
    stores.drafts.create({ content: 'Normal draft\n', loadedGuide: null });
  });
  await page.getByLabel('PR diff summary').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.cm-review-removed').count(), 0);
  assert.equal(await readText(), 'Normal draft\n');
  returnEmptyPulls = true;
  await page.getByRole('button', { name: 'Review PRs', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByText('No open guide PRs found.', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Review loading and empty states, description, editable diff, exact source preservation and draft switching passed.');
} finally {
  await browser?.close();
  await server.close();
}
