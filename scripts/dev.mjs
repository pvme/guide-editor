import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createServer, loadEnv } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backendRoot = resolve(root, 'cloud-functions/guide-pr');
const backendMain = resolve(backendRoot, 'node_modules/@google-cloud/functions-framework/build/src/main.js');

export function localBackendEnv(config, system = process.env) {
  // Forward only the OAuth settings needed locally, never production App keys.
  const oauth = Object.fromEntries(Object.entries(config).filter(([key]) =>
    /^(?:(?:GUIDE_EDITOR_)?GITHUB_OAUTH_CLIENT_(?:ID|SECRET)|DISCORD_CLIENT_(?:ID|SECRET)|GUIDE_EDITOR_REVIEWER_GITHUB_LOGINS)$/.test(key)));
  const runtime = Object.fromEntries(Object.entries(system).filter(([key]) =>
    /^(?:path|systemroot|windir|temp|tmp|home|userprofile|localappdata|appdata)$/i.test(key)));
  return {
    ...runtime,
    ...oauth,
    DRY_RUN: 'true',
    PVME_SUBMIT_SECRET: randomBytes(32).toString('hex'),
    AUTH_COOKIE_SECRET: randomBytes(32).toString('hex'),
    AUTH_COOKIE_SECURE: 'false',
    AUTH_COOKIE_SAMESITE: 'Lax',
    ALLOWED_ORIGIN: 'http://localhost:5173',
    TRUSTED_ORIGIN: 'http://localhost:5173',
    FRONTEND_ORIGIN: 'http://localhost:5173/guide-editor/',
    GUIDE_EDITOR_GITHUB_OAUTH_REDIRECT_URI: 'http://localhost:8080/auth/github/callback',
    DISCORD_REDIRECT_URI: 'http://localhost:5173/api/guide-pr/auth/discord/callback',
  };
}

export async function startBackend(env, port = 8080) {
  if (!existsSync(backendMain)) {
    console.warn('[dev] Local backend dependencies missing. Run: npm --prefix cloud-functions/guide-pr ci');
    return null;
  }
  const child = spawn(process.execPath, [backendMain, '--target=submitGuideUpdate', `--port=${port}`], {
    cwd: backendRoot, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Wait for this child to bind before allowing the proxy to use the port.
  try {
    await new Promise((resolveReady, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Local backend startup timed out.')), 15000);
      const finish = callback => value => { clearTimeout(timer); callback(value); };
      child.once('error', finish(reject));
      child.once('exit', finish(() => reject(new Error(`Local backend stopped before startup; check whether port ${port} is occupied.`))));
      child.stdout.on('data', data => {
        process.stdout.write(data);
        output = (output + data).slice(-4096);
        if (output.includes(`URL: http://localhost:${port}/`)) finish(resolveReady)();
      });
      child.stderr.on('data', data => process.stderr.write(data));
    });
    return child;
  } catch (error) {
    child.kill();
    console.warn(`[dev] ${error.message} Starting the editor without local authentication.`);
    return null;
  }
}

export async function dev() {
  const customEnv = resolve(root, '.dev.env');
  const config = {
    ...loadEnv('development', root, ''),
    ...(existsSync(customEnv) ? parseEnv(readFileSync(customEnv, 'utf8')) : {}),
    ...process.env,
  };
  const backendEnv = localBackendEnv(config);
  const backend = await startBackend(backendEnv);
  // Only public endpoint configuration and the server proxy secret reach Vite.
  // Never let an absent local backend silently select a production upstream.
  process.env.VITE_GUIDE_PR_ENDPOINT_LOCAL = 'http://localhost:8080';
  process.env.VITE_GUIDE_PR_ENDPOINT_LIVE = '';
  process.env.PVME_SUBMIT_SECRET = backend ? backendEnv.PVME_SUBMIT_SECRET : '';
  let server;
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    backend?.kill();
    await server?.close();
  };
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  process.once('exit', () => backend?.kill());
  backend?.once('exit', () => {
    if (!closing) console.warn('[dev] Local backend stopped. Restart npm run dev to restore authentication.');
  });
  try {
    server = await createServer({ root, server: { host: 'localhost', port: 5173, strictPort: true } });
    await server.listen();
    server.printUrls();
    const githubConfigured = (backendEnv.GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_ID || backendEnv.GITHUB_OAUTH_CLIENT_ID)
      && (backendEnv.GUIDE_EDITOR_GITHUB_OAUTH_CLIENT_SECRET || backendEnv.GITHUB_OAUTH_CLIENT_SECRET);
    console.log(backend && githubConfigured
      ? '[dev] GitHub login ready; click GitHub login in the editor. Submissions run in dry-run mode.'
      : '[dev] GitHub login unavailable. Add development OAuth credentials to .dev.env and restart. The editor is available without login.');
  } catch (error) {
    await stop();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  dev().catch(error => { console.error(error.message); process.exitCode = 1; });
}
