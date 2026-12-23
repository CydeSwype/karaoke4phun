// Background music for the gaps between songs, two ways:
// - Generated: pure Web Audio, no samples. A soft electric-piano chord loop, a sub bass, a beat and the odd
//   plucked melody note. Every run picks a different key and progression and the melody is random, so it never
//   loops exactly. A "vibe" sets the tempo, groove, chords and brightness.
// - Recorded: the same music rendered ahead of time to MP3 (scripts/render-music.mjs), played as a plain audio
//   file. For TVs too slow to generate music live, like a first-generation Chromecast.

const MUSIC = (() => {

  // Chords as MIDI notes (C major / A minor family), with the bass root. All sit in a warm mid register.
  const CHORDS = {
    Am9: { root: 45, notes: [57, 60, 64, 67, 71] },
    Fmaj9: { root: 41, notes: [53, 57, 60, 64, 67] },
    Cmaj9: { root: 36, notes: [52, 55, 59, 62, 64] },
    G69: { root: 43, notes: [55, 59, 62, 64, 69] },
    Em9: { root: 40, notes: [52, 55, 59, 62, 66] },
    Dm9: { root: 38, notes: [50, 53, 57, 60, 64] },
  };
  const PROGRESSIONS = [
    ['Am9', 'Fmaj9', 'Cmaj9', 'G69'],
    ['Fmaj9', 'Em9', 'Dm9', 'Cmaj9'],
    ['Dm9', 'G69', 'Cmaj9', 'Am9'],
    ['Am9', 'Dm9', 'Em9', 'Fmaj9'],
  ];
  const MELODY_POOL = [69, 72, 74, 76, 79, 81, 84]; // A minor pentatonic, so nothing clashes

  // Vibes for generated music. bpm and swing set the groove (swing: how late the off-beat eighths land, as a
  // fraction of a beat), drums picks a pattern, brightness opens the tone filter, melody is how often a melody
  // note plays, sustain stretches the piano chords. Keep the ids in step with MUSIC_VIBES in server/room.js.
  const VIBES = {
    lounge: {
      name: 'Late Night Lounge', bpm: 78, swing: 0.1, drums: 'lazy', brightness: 1, melody: 0.24, sustain: 1,
      progressions: PROGRESSIONS,
    },
    pancakes: {
      name: 'Sunday Pancakes', bpm: 90, swing: 0.14, drums: 'lazy', brightness: 1.25, melody: 0.34, sustain: 0.85,
      progressions: [['Cmaj9', 'Am9', 'Fmaj9', 'G69'], ['Fmaj9', 'G69', 'Em9', 'Am9'], ['Cmaj9', 'Fmaj9', 'Dm9', 'G69']],
    },
    rainy: {
      name: 'Rainy Window', bpm: 66, swing: 0.06, drums: 'soft', brightness: 0.75, melody: 0.18, sustain: 1.35,
      progressions: [['Am9', 'Fmaj9', 'Dm9', 'Em9'], ['Dm9', 'Am9', 'Fmaj9', 'Em9']],
    },
    bonfire: {
      name: 'Beach Bonfire', bpm: 84, swing: 0.16, drums: 'lazy', brightness: 1.1, melody: 0.3, sustain: 0.9,
      progressions: [['Cmaj9', 'G69', 'Am9', 'Fmaj9'], ['Fmaj9', 'Cmaj9', 'G69', 'G69']],
    },
    neon: {
      name: 'Neon Taxi', bpm: 100, swing: 0, drums: 'straight', brightness: 1.15, melody: 0.28, sustain: 0.7,
      progressions: [['Am9', 'Fmaj9', 'Cmaj9', 'G69'], ['Am9', 'Em9', 'Fmaj9', 'G69']],
    },
    disco: {
      name: 'Disco Nap', bpm: 112, swing: 0, drums: 'four', brightness: 1.3, melody: 0.2, sustain: 0.6,
      progressions: [['Am9', 'Dm9', 'G69', 'Cmaj9'], ['Fmaj9', 'G69', 'Am9', 'Am9']],
    },
  };
  const DEFAULT_VIBE = 'lounge';
  const vibeOf = (id) => VIBES[id] ?? VIBES[DEFAULT_VIBE];

  const midiToHz = (m) => 440 * 2 ** ((m - 69) / 12);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const chance = (p) => Math.random() < p;

  /** Builds the synth graph on `ctx` and returns controls. `dest` is where the music goes. */
  /**
   * `light` trims voices for weak devices (a Chromecast). `fx` adds the echo and reverb; without them
   * the music is dry, and the two most expensive parts of the graph are never built. `vibe` is a VIBES id.
   */
  function createEngine(ctx, dest = ctx.destination, { light = false, fx = true, vibe = DEFAULT_VIBE } = {}) {
    const V = vibeOf(vibe);
    const beat = 60 / V.bpm;
    const SWING = V.swing;
    const stepLen = beat / 4; // 16th notes
    const transpose = pick([-3, -2, 0, 0, 2, 3]);

    // ---- signal chain: voices -> bus -> warm lowpass -> glue compressor -> master -> dest
    const master = ctx.createGain();
    master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -26; // catches the sum of kick + chord + bass before it can clip
    comp.ratio.value = 4;
    comp.knee.value = 20;
    comp.attack.value = 0.02;
    comp.release.value = 0.25;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 5200 * V.brightness;
    const bus = ctx.createGain();
    bus.connect(tone).connect(comp).connect(master).connect(dest);

    // Effects: a shared reverb (generated decaying-noise impulse) and a dotted-eighth echo for the
    // melody. Off means the voices skip them entirely, so a slow device never has to run them.
    let reverbSend = null;
    let echoSend = null;
    if (fx) {
      const reverb = ctx.createConvolver();
      reverb.buffer = makeImpulse(ctx, light ? 1.1 : 2.6); // the long tail is the most expensive thing here
      reverbSend = ctx.createGain();
      reverbSend.gain.value = light ? 0.22 : 0.3;
      reverbSend.connect(reverb).connect(bus);

      const echo = ctx.createDelay(1);
      echo.delayTime.value = beat * 0.75;
      const echoTone = ctx.createBiquadFilter();
      echoTone.type = 'lowpass';
      echoTone.frequency.value = 2200;
      const echoFb = ctx.createGain();
      echoFb.gain.value = 0.38;
      echoSend = ctx.createGain();
      echoSend.gain.value = 0.5;
      echoSend.connect(echo);
      echo.connect(echoTone).connect(echoFb).connect(echo);
      echoTone.connect(bus);
      echoTone.connect(reverbSend);
    }
    const toReverb = (node) => reverbSend && node.connect(reverbSend);
    const toEcho = (node) => echoSend && node.connect(echoSend);

    const noise = makeNoise(ctx);

    // ---- voices
    function envGain(t, peak, attack, decay) {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
      return g;
    }

    /** Soft electric piano: a sine carrier with a short FM "tine" at the start, through a mellow filter. */
    function keys(t, midi, vel, decay = 2.4) {
      const f = midiToHz(midi);
      const carrier = ctx.createOscillator();
      carrier.frequency.value = f;
      const mod = ctx.createOscillator();
      mod.frequency.value = f; // 1:1 ratio gives that bell-like Rhodes attack
      const modAmt = ctx.createGain();
      modAmt.gain.setValueAtTime(f * 1.1, t);
      modAmt.gain.exponentialRampToValueAtTime(f * 0.05, t + 0.5);
      mod.connect(modAmt).connect(carrier.frequency);
      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.value = 1700 + vel * 900;
      const env = envGain(t, 0.075 * vel, 0.012, decay);
      carrier.connect(filt).connect(env);
      env.connect(bus);
      toReverb(env);
      for (const o of [carrier, mod]) {
        o.start(t);
        o.stop(t + decay + 0.1);
      }
    }

    function bass(t, midi, vel, len) {
      const o = ctx.createOscillator();
      o.frequency.value = midiToHz(midi);
      const o2 = ctx.createOscillator(); // a touch of triangle so it still reads on small TV speakers
      o2.type = 'triangle';
      o2.frequency.value = midiToHz(midi);
      const g2 = ctx.createGain();
      g2.gain.value = 0.25;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.2 * vel, t + 0.02);
      env.gain.setTargetAtTime(0.0001, t + len * 0.6, len * 0.18);
      o.connect(env);
      o2.connect(g2).connect(env);
      env.connect(bus);
      for (const x of [o, o2]) {
        x.start(t);
        x.stop(t + len * 1.4);
      }
    }

    function pluck(t, midi, vel) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = midiToHz(midi);
      const env = envGain(t, 0.05 * vel, 0.006, 0.7);
      o.connect(env);
      env.connect(bus);
      toEcho(env);
      toReverb(env);
      o.start(t);
      o.stop(t + 0.8);
    }

    function kick(t, vel) {
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(130, t);
      o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
      const env = envGain(t, 0.55 * vel, 0.003, 0.32);
      o.connect(env).connect(bus);
      o.start(t);
      o.stop(t + 0.4);
    }

    // Drum filters are shared: one bandpass for every snare and one highpass for every hat, instead of a
    // new filter per hit. Same sound (the settings never change), far fewer nodes for a slow device.
    const drumFilters = new Map();
    function drumFilter(type, freq, q, { wet = false } = {}) {
      const key = `${type}:${freq}:${q}:${wet}`;
      if (!drumFilters.has(key)) {
        const filt = ctx.createBiquadFilter();
        filt.type = type;
        filt.frequency.value = freq;
        filt.Q.value = q;
        filt.connect(bus);
        if (wet) toReverb(filt);
        drumFilters.set(key, filt);
      }
      return drumFilters.get(key);
    }

    function noiseHit(t, { type, freq, q = 0.7, peak, decay, wet = false }) {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      const env = envGain(t, peak, 0.002, decay);
      src.connect(env).connect(drumFilter(type, freq, q, { wet }));
      src.start(t, Math.random() * 0.5);
      src.stop(t + decay + 0.05);
    }
    const snare = (t, vel) => noiseHit(t, { type: 'bandpass', freq: 1900, q: 0.9, peak: 0.2 * vel, decay: 0.16, wet: true });
    const hat = (t, vel) => noiseHit(t, { type: 'highpass', freq: 7500, peak: 0.06 * vel, decay: 0.045 });

    /** One 16th-note step of a drum pattern. `swung` is the step's time with the vibe's swing applied. */
    function drums(pattern, t, s, swung, lastBar) {
      if (pattern === 'soft') {
        // Brushes: a kick on the one, a quiet backbeat, hats on the beat only.
        if (s === 0) kick(t, 0.8);
        if (s === 10 && chance(0.4)) kick(swung, 0.5);
        if (s === 4 || s === 12) snare(t, 0.55);
        if (s % 4 === 0) hat(t, 0.4 + Math.random() * 0.3);
        return;
      }
      if (pattern === 'straight') {
        // A steady drive: kick on one and three, backbeat, even eighth hats.
        if (s === 0 || s === 8) kick(t, 1);
        if (s === 14 && chance(0.35)) kick(t, 0.6);
        if (s === 4 || s === 12) snare(t, 0.9);
        if (s % 2 === 0) hat(t, s % 4 === 2 ? 0.8 : 0.5);
        return;
      }
      if (pattern === 'four') {
        // Four on the floor, with off-beat hats.
        if (s % 4 === 0) kick(t, s === 0 ? 1 : 0.85);
        if (s === 4 || s === 12) snare(t, 0.8);
        if (s % 4 === 2) hat(t, 0.9);
        else if (s % 2 === 1 && chance(0.4)) hat(t, 0.3);
        return;
      }
      // 'lazy': kick, soft backbeat, relaxed hats
      if (s === 0) kick(t, 1);
      if (s === 10 && chance(0.8)) kick(swung, 0.8);
      if (s === 7 && chance(0.3)) kick(t, 0.6);
      if (s === 4 || s === 12) snare(t, s === 4 ? 0.85 : 1);
      if (s === 15 && lastBar && chance(0.5)) snare(t, 0.4);
      if (s % 2 === 0) hat(swung, 0.55 + Math.random() * 0.45);
      else if (chance(0.18)) hat(t, 0.3);
    }

    // ---- sequencer: schedules 16th-note steps ahead of the audio clock
    let step = 0; // 0..15 within the bar
    let barIndex = 0;
    let nextTime = 0;
    let progression = pick(V.progressions);
    let lastMelody = pick(MELODY_POOL);

    function playStep(t, s, chordName) {
      const chord = CHORDS[chordName];
      const swung = s % 4 === 2 ? t + SWING * beat : t; // lazy off-beat eighths
      const lastBar = barIndex % 4 === 3;

      // Chords: a full strum on the one, and a softer re-hit later in the bar.
      if (s === 0 || (s === 10 && chance(0.65))) {
        const full = s === 0;
        // On a light device play three of the five chord notes: fewer voices, same harmony.
        chord.notes.forEach((n, i) => (light && i % 2 === 1) || keys(swung + i * 0.014 + Math.random() * 0.01, n + transpose, (full ? 0.85 : 0.5) * (0.85 + Math.random() * 0.15), (full ? 3.2 : 1.6) * V.sustain));
      }

      // Bass
      if (s === 0) bass(t, chord.root + transpose, 1, beat * 1.6);
      if (s === 10 && chance(0.7)) bass(swung, chord.root + transpose, 0.7, beat * 0.9);
      if (s === 14 && chance(0.3)) bass(t, chord.root + transpose + 7, 0.6, beat * 0.5);

      drums(V.drums, t, s, swung, lastBar);

      // Sparse melody: wander gently around the last note
      if ([2, 6, 8, 12, 14].includes(s) && chance(V.melody)) {
        const i = MELODY_POOL.indexOf(lastMelody);
        const next = MELODY_POOL[Math.max(0, Math.min(MELODY_POOL.length - 1, i + pick([-2, -1, -1, 1, 1, 2])))];
        lastMelody = next;
        pluck(swung, next + transpose, 0.7 + Math.random() * 0.3);
      }
    }

    function scheduleUntil(until) {
      while (nextTime < until) {
        playStep(nextTime, step, progression[barIndex % 4]);
        nextTime += stepLen;
        step += 1;
        if (step === 16) {
          step = 0;
          barIndex += 1;
          if (barIndex % 4 === 0 && chance(0.4)) progression = pick(V.progressions);
        }
      }
    }

    /** Restarts on a clean bar line, `delay` seconds from now. */
    function restart(from = ctx.currentTime, delay = 0.15) {
      step = 0;
      nextTime = from + delay;
    }

    function fadeTo(level, seconds) {
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.setTargetAtTime(level, now, Math.max(0.01, seconds / 3));
    }

    /** Unhooks the engine from the speakers once it has faded out. */
    function dispose() {
      master.disconnect();
    }

    return { scheduleUntil, restart, fadeTo, master, dispose, fx, vibe: VIBES[vibe] ? vibe : DEFAULT_VIBE };
  }

  function makeNoise(ctx) {
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function makeImpulse(ctx, seconds) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    }
    return buf;
  }

  // ---- recorded music: plain MP3 files, so a slow TV only has to play a file -------------------------

  const TRACKS_URL = '/music/tracks.json';

  /** Plays the recorded tracks in turn through an <audio> element, fading with its volume. */
  function createRecordedPlayer(makeAudio = () => new Audio()) {
    const audio = makeAudio();
    audio.preload = 'auto';
    audio.volume = 0;
    let tracks = [];
    let index = Math.floor(Math.random() * 1000); // start somewhere different each night
    let fadeTimer = null;
    let wanted = false;

    const load = () => {
      if (!tracks.length) return false;
      audio.src = tracks[index % tracks.length].src;
      return true;
    };
    audio.addEventListener('ended', () => {
      index += 1;
      if (load() && wanted) audio.play()?.catch?.(() => {});
    });

    function fadeTo(level, seconds, then) {
      clearInterval(fadeTimer);
      const from = audio.volume;
      const steps = Math.max(1, Math.round((seconds * 1000) / 50));
      let n = 0;
      fadeTimer = setInterval(() => {
        n += 1;
        audio.volume = Math.max(0, Math.min(1, from + ((level - from) * n) / steps));
        if (n >= steps) {
          clearInterval(fadeTimer);
          then?.();
        }
      }, 50);
    }

    return {
      kind: 'recorded',
      /** Sets the track list ([{ src }]), as read from tracks.json. */
      setTracks(list) {
        tracks = Array.isArray(list) ? list.filter((t) => typeof t?.src === 'string') : [];
        if (!audio.src) load();
        if (wanted) this.play();
      },
      play() {
        wanted = true;
        if (!audio.src && !load()) return; // the list hasn't arrived yet: setTracks starts it
        audio.play()?.catch?.(() => {});
        fadeTo(1, 2.2); // the files are already mixed at the live music's level
      },
      stop() {
        wanted = false;
        fadeTo(0, 0.9, () => wanted || audio.pause());
      },
      dispose() {
        wanted = false;
        clearInterval(fadeTimer);
        audio.pause();
      },
      get track() {
        return tracks.length ? index % tracks.length : -1;
      },
      audio,
    };
  }

  // ---- the live player: generated or recorded, fades in and out ----------------------------------

  const LEVEL = 0.55; // headroom: at 0.8 the loudest hits could clip, which sounds crunchy on a small TV speaker
  let unlocked = false;
  let ctx = null;
  let source = null; // the generator or the recorded player now in use
  let timer = null;
  let stopTimer = null;
  let playing = false;
  let light = false;
  let options = { generated: false, fx: false, vibe: DEFAULT_VIBE };
  let tracks = null; // the recorded track list, once fetched
  let ahead = 0.5; // how far ahead notes are scheduled (seconds)
  let every = 120; // how often the scheduler wakes (ms)

  function generator() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      // A Chromecast has a weak processor: ask for big audio buffers (fewer dropouts) and a lighter engine.
      ctx = light ? new AC({ latencyHint: 'playback' }) : new AC();
    }
    const engine = createEngine(ctx, ctx.destination, { light, fx: options.fx, vibe: options.vibe });
    return {
      kind: 'generated',
      engine,
      play() {
        clearTimeout(stopTimer);
        ctx.resume();
        if (!timer) {
          engine.restart();
          engine.scheduleUntil(ctx.currentTime + ahead);
          timer = setInterval(() => source?.engine?.scheduleUntil(ctx.currentTime + ahead), every);
        }
        engine.fadeTo(LEVEL, 2.2);
      },
      stop() {
        if (!timer) return;
        engine.fadeTo(0, 0.9);
        clearTimeout(stopTimer);
        stopTimer = setTimeout(() => {
          clearInterval(timer);
          timer = null;
        }, 1500);
      },
      dispose() {
        engine.fadeTo(0, 0.3);
        setTimeout(() => engine.dispose(), 1500);
      },
      matches: (o) => o.generated && engine.fx === o.fx && engine.vibe === (VIBES[o.vibe] ? o.vibe : DEFAULT_VIBE),
    };
  }

  function recorded() {
    if (typeof Audio === 'undefined') return null;
    const player = createRecordedPlayer();
    player.matches = (o) => !o.generated;
    if (tracks) player.setTracks(tracks);
    else {
      fetch(TRACKS_URL)
        .then((r) => r.json())
        .then((list) => {
          tracks = list;
          if (source?.kind === 'recorded') source.setTracks(list);
        })
        .catch(() => {});
    }
    return player;
  }

  /** Swaps to the source the options call for, fading the old one out. */
  function useOptions() {
    if (!unlocked || source?.matches(options)) return;
    const old = source;
    if (old?.kind === 'generated' && timer) {
      clearInterval(timer);
      timer = null;
    }
    old?.dispose();
    source = options.generated ? generator() : recorded();
    if (playing) source?.play();
  }

  return {
    createEngine,
    createRecordedPlayer,
    VIBES,
    DEFAULT_VIBE,

    /** Call from a click handler: browsers only allow audio after a user gesture. */
    unlock({ light: lightDevice = false } = {}) {
      if (unlocked) return;
      unlocked = true;
      light = lightDevice;
      ahead = light ? 1.2 : 0.5;
      every = light ? 250 : 120;
      useOptions();
    },

    /**
     * generated: make music live (true) or play the recorded tracks (false). fx: echo and reverb on
     * generated music. vibe: a VIBES id. A change takes effect at once, with a short crossfade.
     */
    configure({ generated = options.generated, fx = options.fx, vibe = options.vibe } = {}) {
      options = { generated: Boolean(generated), fx: Boolean(fx), vibe: VIBES[vibe] ? vibe : DEFAULT_VIBE };
      useOptions();
    },

    get options() {
      return { ...options };
    },

    get source() {
      return source?.kind ?? null;
    },

    play() {
      playing = true;
      source?.play();
    },

    stop() {
      playing = false;
      source?.stop();
    },
  };
})();
