import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';

/** Starts the real server on a spare port with its own data folder. */
export async function startServer({ dataDir = mkdtempSync(path.join(tmpdir(), 'kf-test-')) } = {}) {
  const port = 4000 + Math.floor(Math.random() * 5000);
  const server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(port), YOUTUBE_API_KEY: '', DATA_DIR: dataDir },
    stdio: 'pipe',
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('running') && resolve());
    server.on('exit', () => reject(new Error('server exited')));
  });
  const sockets = [];
  const connect = () => {
    const s = io(`http://localhost:${port}`, { forceNew: true, transports: ['websocket'], reconnection: false });
    sockets.push(s);
    return s;
  };
  const stop = (signal = 'SIGTERM') =>
    new Promise((resolve) => {
      sockets.forEach((s) => s.close());
      server.once('exit', resolve);
      server.kill(signal);
    });
  return { port, dataDir, connect, stop };
}

export const call = (s, event, payload = {}) => new Promise((res) => s.emit(event, payload, res));
export const video = (n) => ({ videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}` });
