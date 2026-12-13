import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { Room, CLAIM_LAPSE_MS } from './room.js';

// Saves the parties to disk so a restart (a deploy, a crash) doesn't end them: the TV gets its code back,
// phones reconnect, and the queue is still there. Parties are deleted from the file once they have been idle
// for ROOM_IDLE_MS, the same moment they're dropped from memory.

const SAVE_DELAY_MS = 2000;

export class RoomStore {
  constructor({ file = path.resolve('data/rooms.json'), idleMs, now = Date.now } = {}) {
    this.file = file;
    this.idleMs = idleMs;
    this.now = now;
    this.timer = null;
    this.getRooms = () => [];
  }

  /** Reads saved parties that are still fresh. A missing or unreadable file just means starting empty. */
  async load() {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8'));
      const cutoff = this.now() - this.idleMs;
      return (raw.rooms ?? [])
        .filter((r) => (r.lastActivity ?? 0) >= (r.claimedAt ? this.now() - CLAIM_LAPSE_MS : cutoff))
        .map((r) => {
          try {
            return Room.fromJSON(r);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  /** Call whenever a party changes; writes once things settle. */
  saveSoon(getRooms) {
    if (getRooms) this.getRooms = getRooms;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.save().catch((err) => console.error('room save failed:', err.message));
    }, SAVE_DELAY_MS);
    this.timer.unref?.();
  }

  async save() {
    clearTimeout(this.timer);
    this.timer = null;
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ rooms: this.getRooms() }), { mode: 0o600 });
    await rename(tmp, this.file); // atomic, so a crash never leaves half a file
  }
}
