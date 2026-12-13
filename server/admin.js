import path from 'node:path';
import express from 'express';
import { createLimiter } from './ratelimit.js';
import { COOKIE, SESSION_DAYS, isAuthed, makeToken, passwordMatches } from './adminAuth.js';

/**
 * The owner-only admin page: live stats over a socket, history over HTTP. Disabled unless ADMIN_PASSWORD is set.
 * `getLive()` returns the live snapshot; `getHistory({days, tzMinutes})` the aggregates.
 */
export function mountAdmin({ app, io, getLive, getHistory }) {
  const password = () => process.env.ADMIN_PASSWORD;
  const dir = path.resolve('server/admin');
  const loginLimiter = createLimiter({ windowMs: 15 * 60_000, max: 8 });

  const authed = (req) => isAuthed(req.headers.cookie, password());
  const noStore = (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    next();
  };
  const enabled = (req, res, next) => (password() ? next() : res.status(404).end());
  const gate = (req, res, next) => (authed(req) ? next() : res.status(401).json({ error: 'Not signed in' }));

  const router = express.Router();
  router.use(enabled, noStore);

  router.get('/', (req, res) => res.sendFile(path.join(dir, authed(req) ? 'admin.html' : 'login.html')));

  router.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    if (!loginLimiter.hit(req.ip)) return res.redirect(303, '/admin?error=2');
    if (!passwordMatches(req.body?.password ?? '', password())) return res.redirect(303, '/admin?error=1');
    const secure = req.secure ? '; Secure' : '';
    res.set('Set-Cookie', `${COOKIE}=${makeToken(password())}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure}`);
    res.redirect(303, '/admin');
  });

  router.post('/logout', (req, res) => {
    res.set('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    res.redirect(303, '/admin');
  });

  // The page's script is only served to a signed-in browser.
  router.get('/admin.js', (req, res) => (authed(req) ? res.sendFile(path.join(dir, 'admin.js')) : res.status(401).end()));

  // The same snapshot the live tab shows, as plain JSON (handy for looking things up without the page).
  router.get('/api/live', gate, (req, res) => res.json(getLive(Math.max(-840, Math.min(840, Number(req.query.tz) || 0)))));

  router.get('/api/history', gate, (req, res) => {
    const days = Number(req.query.days) || 30;
    const tzMinutes = Math.max(-840, Math.min(840, Number(req.query.tz) || 0));
    res.json(getHistory({ days, tzMinutes }));
  });

  app.use('/admin', router);

  // Realtime: the same cookie authenticates the socket. One shared timer pushes a fresh snapshot while anyone is watching.
  const ns = io.of('/admin');
  ns.use((socket, next) => (password() && isAuthed(socket.handshake.headers.cookie, password()) ? next() : next(new Error('unauthorized'))));
  ns.on('connection', (socket) => {
    socket.data.tz = 0;
    socket.on('tz', (v) => { socket.data.tz = Math.max(-840, Math.min(840, Number(v) || 0)); });
    socket.emit('live', getLive(0));
  });
  const timer = setInterval(() => {
    if (!ns.sockets.size) return;
    // Each viewer gets "today" in their own timezone.
    for (const s of ns.sockets.values()) s.emit('live', getLive(s.data.tz ?? 0));
  }, 2000);
  timer.unref();
}
