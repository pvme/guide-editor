// Optional browser regression using an existing Playwright installation.
// No environment files, credentials or external writes are used.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer, preview } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import svelteConfig from '../svelte.config.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true,
  ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
try {
  for (const production of [false, true]) {
    const server = production
      ? await preview({ configFile: false, envFile: false, base: '/guide-editor/', preview: { host: '127.0.0.1', port: 5189, strictPort: true } })
      : await createServer({ configFile: false, envFile: false, base: '/guide-editor/',
        plugins: [tailwindcss(), svelte(svelteConfig)], server: { host: '127.0.0.1', port: 5189, strictPort: true } });
    if (!production) await server.listen();
    const close = () => production ? new Promise(resolve => server.httpServer.close(resolve)) : server.close();
    try {
      // Check a delayed GitHub response and failure without any local fallback.
      for (const offline of [false, true]) {
        const context = await browser.newContext();
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        const errors = [];
        let releaseAllowed;
        const allowedGate = new Promise(resolve => { releaseAllowed = resolve; });
        let allowedRequested;
        const allowedRequest = new Promise(resolve => { allowedRequested = resolve; });
        const failedWorkerClosed = offline
          ? page.waitForEvent('worker').then(worker => new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Failed spellcheck worker did not stop')), 10000);
            worker.once('close', () => { clearTimeout(timeout); resolve(); });
          })) : null;
        page.on('pageerror', error => errors.push(error.message));
        await context.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.hostname === '127.0.0.1') {
            if (url.pathname.includes('/api/')) return route.fulfill({ json: { user: null } });
            return route.continue();
          }
          if (url.pathname.endsWith('/.github/cspell/allow.txt')) {
            allowedRequested();
            if (offline) return route.abort();
            await allowedGate;
            return route.fulfill({ body: 'adren\ncustompvmeterm\n' });
          }
          if (url.pathname.endsWith('/channels.json') || url.pathname.endsWith('/roles.json') || url.pathname.endsWith('/users.json')) return route.fulfill({ json: [] });
          if (url.pathname.endsWith('.json')) return route.fulfill({ json: {} });
          return route.fulfill({ body: '' });
        });
        try {
          await page.goto('http://127.0.0.1:5189/guide-editor/');
          const editor = page.locator('.cm-content');
          await editor.fill('unowned tradeable tradable colour armour defence adren mispeling armor custompvmeterm `codewrng` https://wrng.invalid');
          await allowedRequest;
          assert.equal(await page.locator('.cm-spelling').count(), 0);
          if (offline) {
            await failedWorkerClosed;
            assert.equal(await page.locator('.cm-spelling').count(), 0);
            assert.ok((await editor.innerText()).includes('custompvmeterm'));
            assert.deepEqual(errors, []);
            console.log(`Spellcheck verified: ${production ? 'production' : 'development'}, unavailable GitHub list`);
            continue;
          }
          releaseAllowed();
          await page.waitForFunction(expected => [...document.querySelectorAll('.cm-spelling')].map(el => el.textContent).join(',') === expected,
            'mispeling,armor');
          const before = await editor.innerText();
          await page.getByRole('button', { name: 'Options', exact: true }).click();
          const toggle = page.getByLabel('British English spellcheck');
          await toggle.uncheck();
          assert.equal(await page.locator('.cm-spelling').count(), 0);
          await toggle.check();
          await page.getByTitle('Close', { exact: true }).click();
          await page.waitForSelector('.cm-spelling');
          assert.equal(await editor.innerText(), before);
          await editor.fill('colour armour defence adren');
          await page.waitForFunction(() => !document.querySelector('.cm-spelling'));
          await editor.fill('mispeling');
          await page.waitForSelector('.cm-spelling');
          await page.getByRole('button', { name: 'Options', exact: true }).click();
          await toggle.uncheck();
          await page.reload();
          await editor.waitFor();
          await page.getByRole('button', { name: 'Options', exact: true }).click();
          assert.equal(await page.getByLabel('British English spellcheck').isChecked(), false);
          assert.deepEqual(errors, []);
          console.log(`Spellcheck verified: ${production ? 'production' : 'development'}, direct GitHub load`);
        } finally { await context.close(); }
      }
    } finally { await close(); }
  }
} finally { await browser.close(); }
