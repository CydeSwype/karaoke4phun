// The vibes the host can pick for generated between-song music, for the console's menu. The music itself
// is in music.js (VIBES), and the server checks ids against MUSIC_VIBES in server/room.js; a test keeps the
// three lists in step.

/* exported Vibes */
const Vibes = {
  DEFAULT: 'lounge',
  CHOICES: [
    { id: 'lounge', name: 'Late Night Lounge' },
    { id: 'pancakes', name: 'Sunday Pancakes' },
    { id: 'rainy', name: 'Rainy Window' },
    { id: 'bonfire', name: 'Beach Bonfire' },
    { id: 'neon', name: 'Neon Taxi' },
    { id: 'disco', name: 'Disco Nap' },
  ],

  /** A random vibe other than `current`, so Shuffle always changes something. */
  shuffle(current, random = Math.random) {
    const others = Vibes.CHOICES.filter((v) => v.id !== current);
    return others[Math.floor(random() * others.length)].id;
  },
};
