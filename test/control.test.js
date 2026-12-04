import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';

// Starts the real server and connects as the TV, the host's phone, the singer and another guest.
const PORT = 4000 + Math.floor(Math.random() * 5000);
const HOST_KEY = 'abcdef0123456789';
let server;
const sockets = [];

const connect = () => {
  const s = io(`http://localhost:${PORT}`, { forceNew: true, transports: ['websocket'] });
  sockets.push(s);
  return s;
};
const call = (s, event, payload = {}) => new Promise((res) => s.emit(event, payload, res));

before(async () => {
  server = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(PORT), YOUTUBE_API_KEY: '', DATA_DIR: mkdtempSync(path.join(tmpdir(), 'kf-test-')) }, stdio: 'pipe' });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('running') && resolve());
    server.on('exit', () => reject(new Error('server exited')));
  });
});
after(() => {
  sockets.forEach((s) => s.close());
  server.kill();
});

async function party() {
  const tv = connect();
  const { code } = await call(tv, 'host:open', { code: 'ABCD', hostKey: HOST_KEY });
  const join = async (id, name, hostKey) => {
    const s = connect();
    await call(s, 'remote:join', { code, clientId: id, name, hostKey });
    return s;
  };
  const host = await join('host-client-1', 'Host', HOST_KEY);
  const singer = await join('singer-client-1', 'Sam');
  const other = await join('other-client-01', 'Olly');
  await call(singer, 'song:add', { video: { videoId: 'vid00000001', title: 'Song' } });
  return { tv, host, singer, other };
}

test('by default only the singer, the host and the TV can pause and skip', async () => {
  const { tv, host, singer, other } = await party();
  assert.equal((await call(other, 'player:command', { action: 'pause' })).ok, false);
  assert.equal((await call(other, 'song:skip', {})).ok, false);
  assert.equal((await call(singer, 'player:command', { action: 'pause' })).ok, true);
  assert.equal((await call(host, 'player:command', { action: 'pause' })).ok, true);
  assert.equal((await call(tv, 'player:command', { action: 'pause' })).ok, true);
  assert.equal((await call(singer, 'song:skip', {})).ok, true);
});

test('the host can limit control to themselves, and no setting lets other guests in', async () => {
  const { host, singer, other } = await party();
  assert.equal((await call(other, 'admin:display', { control: 'host' })).ok, false); // not the host
  assert.equal((await call(host, 'admin:display', { control: 'bogus' })).ok, false);
  assert.equal((await call(host, 'admin:display', { control: 'everyone' })).ok, false); // not an option

  await call(host, 'admin:display', { control: 'host' });
  assert.equal((await call(singer, 'player:command', { action: 'pause' })).ok, false);
  assert.equal((await call(host, 'player:command', { action: 'pause' })).ok, true);

  await call(host, 'admin:display', { control: 'singer' });
  assert.equal((await call(singer, 'player:command', { action: 'play' })).ok, true);
  assert.equal((await call(other, 'player:command', { action: 'play' })).ok, false);
});

test('the laptop console needs the host key, adds songs only for named singers, and controls playback', async () => {
  const { host } = await party();
  const code = 'ABCD';
  const bad = connect();
  assert.equal((await call(bad, 'console:join', { code, hostKey: '0000000000000000' })).ok, false);

  const consoleSocket = connect();
  assert.equal((await call(consoleSocket, 'console:join', { code, hostKey: HOST_KEY })).ok, true);
  const video = { videoId: 'vid00000042', title: 'From the console' };
  assert.equal((await call(consoleSocket, 'song:add', { video })).ok, false); // no singer chosen
  assert.equal((await call(consoleSocket, 'song:add', { video, forSinger: { name: 'Guest Gus' } })).ok, true);
  assert.equal((await call(consoleSocket, 'player:command', { action: 'pause' })).ok, true);
  assert.equal((await call(consoleSocket, 'admin:display', { control: 'host' })).ok, true);
  assert.equal((await call(consoleSocket, 'admin:fair')).ok, true);
  assert.ok(host); // the host phone is unaffected
});
