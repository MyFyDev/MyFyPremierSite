import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

/*
 * A zero-downtime deploy stops the old container with SIGTERM after traffic
 * has moved. The server must then exit by itself, promptly, even while a
 * client still holds an idle keep-alive connection open.
 *
 * Its own server on its own port: the suite's shared one must keep running.
 */
const PORT = 8093;
const ROOT = path.resolve(import.meta.dirname, '..');

test('SIGTERM: the server stops accepting and exits cleanly', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one run is enough: no browser is involved');

  const child = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, HOST: 'localhost', HTTP_PORT: String(PORT), LOG_LEVEL: 'warn', SSL_KEY: '', SSL_CERT: '' },
    stdio: 'ignore'
  });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));

  const agent = new http.Agent({ keepAlive: true });
  const get = () => new Promise((resolve, reject) => {
    http.get({ host: 'localhost', port: PORT, path: '/robots.txt', agent }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });

  try {
    await expect.poll(() => get().catch(() => 0), { timeout: 10000 }).toBe(200);

    // the agent now holds an idle keep-alive connection to the server
    child.kill('SIGTERM');
    const result = await Promise.race([exited, new Promise(resolve => setTimeout(() => resolve('still running'), 5000))]);
    expect(result).toEqual({ code: 0, signal: null });
    await expect(get()).rejects.toThrow();
  } finally {
    agent.destroy();
    child.kill('SIGKILL');
  }
});
