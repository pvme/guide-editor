import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { createServer } from 'vite';
import { guideSubmitProxy } from '../vite.config.js';
import { localBackendEnv, startBackend } from './dev.mjs';

test('local launcher isolates credentials and forces dry-run even with production settings in the shell', () => {
  const production = { DRY_RUN: 'false', AUTH_COOKIE_SECURE: 'true', AUTH_COOKIE_DOMAIN: '.pvme.io',
    GITHUB_APP_PRIVATE_KEY: 'must-not-forward', AUTH_COOKIE_SECRET: 'production-cookie',
    PVME_SUBMIT_SECRET: 'production-proxy', GUIDE_EDITOR_GITHUB_OAUTH_REDIRECT_URI: 'https://guide-api.pvme.io/auth/github/callback',
    GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_ID: 'development-client', GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_SECRET: 'development-secret' };
  const env = localBackendEnv(production, { ...production, PATH: 'runtime-path', NODE_OPTIONS: '--inspect' });
  assert.equal(env.DRY_RUN, 'true');
  assert.equal(env.AUTH_COOKIE_SECURE, 'false');
  assert.equal(env.AUTH_COOKIE_SAMESITE, 'Lax');
  assert.equal(env.AUTH_COOKIE_DOMAIN, undefined);
  assert.equal(env.GITHUB_APP_PRIVATE_KEY, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.PATH, 'runtime-path');
  assert.equal(env.GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_ID, 'development-client');
  assert.equal(env.GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_SECRET, 'development-secret');
  assert.equal(env.GUIDE_EDITOR_GITHUB_OAUTH_REDIRECT_URI, 'http://localhost:8080/auth/github/callback');
  assert.notEqual(env.AUTH_COOKIE_SECRET, production.AUTH_COOKIE_SECRET);
  assert.notEqual(env.PVME_SUBMIT_SECRET, production.PVME_SUBMIT_SECRET);
  assert.notEqual(env.AUTH_COOKIE_SECRET, localBackendEnv({}).AUTH_COOKIE_SECRET);
});

test('local launcher works without OAuth credentials and supports legacy aliases', () => {
  assert.equal(localBackendEnv({}).GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_ID, undefined);
  const env = localBackendEnv({ GITHUB_OAUTH_CLIENT_ID: 'legacy-client', GITHUB_OAUTH_CLIENT_SECRET: 'legacy-secret' });
  assert.equal(env.GITHUB_OAUTH_CLIENT_ID, 'legacy-client');
  assert.equal(env.GITHUB_OAUTH_CLIENT_SECRET, 'legacy-secret');
});

test('launched backend and Vite proxy work with and without OAuth credentials', {
  timeout: 20000,
  skip: !existsSync(new URL('../cloud-functions/guide-pr/node_modules/@google-cloud/functions-framework/build/src/main.js', import.meta.url)),
}, async () => {
  for (const configured of [false, true]) {
    const listener = createNetServer();
    listener.listen(0, 'localhost');
    await once(listener, 'listening');
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    const env = localBackendEnv(configured ? {
      GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_ID: 'synthetic-development-client',
      GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_SECRET: 'synthetic-development-secret',
    } : {});
    const backend = await startBackend(env, port);
    assert.ok(backend, 'Backend must start with installed dependencies');
    const server = await createServer({ configFile: false, server: { host: 'localhost', port: 0 },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [guideSubmitProxy({ VITE_GUIDE_PR_ENDPOINT_LOCAL: `http://localhost:${port}`,
        PVME_SUBMIT_SECRET: env.PVME_SUBMIT_SECRET })] });
    try {
      await server.listen();
      const url = `http://localhost:${server.httpServer.address().port}/api/guide-pr`;
      const health = await (await fetch(`${url}/`)).json();
      assert.equal(health.mode, 'dry-run');
      assert.equal(health.githubOAuthConfigured, configured);
      assert.equal((await (await fetch(`${url}/auth/me`)).json()).user, null);
      const login = await fetch(`${url}/auth/github/start?returnTo=http%3A%2F%2Flocalhost%3A5173%2Fguide-editor%2F`, { redirect: 'manual' });
      if (configured) {
        assert.equal(login.status, 302);
        const location = new URL(login.headers.get('location'));
        assert.equal(location.origin, 'https://github.com');
        assert.equal(location.searchParams.get('client_id'), 'synthetic-development-client');
        assert.equal(location.searchParams.get('redirect_uri'), 'http://localhost:8080/auth/github/callback');
        assert.ok(login.headers.get('set-cookie'));
        assert.ok(!login.headers.get('set-cookie').includes('; Secure'));
      } else {
        assert.equal(login.status, 500);
        assert.equal((await login.json()).error, 'Guide update submission failed.');
      }
    } finally {
      await server.close();
      const exited = once(backend, 'exit');
      backend.kill();
      await exited;
    }
  }
});
