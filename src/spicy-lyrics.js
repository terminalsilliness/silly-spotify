// ===================== Part 3: Spicy Lyrics extras =====================
//
// Spicy Lyrics asks https://api.spicylyrics.org/query for lyrics. This wraps
// fetch() and changes that one answer, and only when it says "not found": it
// then looks elsewhere, converts what it finds to Spicy Lyrics' format, and puts
// it in the answer. Any problem returns the original answer. In order:
//   1. Spotify, the lyrics it would show itself (credited "Provided by Spotify").
//   2. LRCLIB (lrclib.net), if Spotify has none or only unsynced ones. It is sent
//      the song's title and artist. Spicy Lyrics can't name it, so no credit shows.
// Not lrc.red, Apple Music or Unison: Spicy Lyrics already checks those.
// Part 3 can be switched off in the theme settings. Everything here asks this first.
let spicyOn = null; // read again after a change
window.addEventListener("wa-spicy", () => { spicyOn = null; });
function spicyExtrasOn() {
  try {
    spicyOn ??= JSON.parse(localStorage.getItem("wikiAbout:settings"))?.spicyLyrics !== false;
  } catch {
    spicyOn = true;
  }
  return spicyOn;
}

(function spicyLyricsSpotifyFallback() {
  if (window.__spicySpotifyFallback) return;

  const TAG = "[Lyrics Fallback]";
  const SPICY_QUERY = /^https:\/\/api\.spicylyrics\.org\/query(?:[?#]|$)/;
  const SPOTIFY_LYRICS = "https://spclient.wg.spotify.com/color-lyrics/v2/track/";
  const LRCLIB_SEARCH = "https://lrclib.net/api/search";
  const TIMEOUT_MS = 5000; // per source; Spicy Lyrics gives up on the whole request after 15 s
  const MAX_DURATION_GAP_S = 3; // further apart is another recording, so the timing would be off
  const LAST_LINE_MS = 6000; // used when Spotify gives no end time for the last line
  const nativeFetch = window.fetch;

  // ---- Spotify's lyrics -> Spicy Lyrics' format ----

  // Spotify marks instrumental breaks with an empty line or only music notes.
  const isBreak = (text) => text.replace(/[\s\u200B-\u200D\uFEFF♪♫♬♩]/g, "") === "";

  function convert(body, trackId, source) {
    const lyrics = body?.lyrics;
    if (!Array.isArray(lyrics?.lines)) return null;

    const lines = lyrics.lines.map((line) => ({
      text: String(line?.words ?? "").trim(),
      start: Number(line?.startTimeMs),
      end: Number(line?.endTimeMs),
    }));
    const sung = lines.filter((line) => !isBreak(line.text));
    if (!sung.length) return null;

    const synced =
      (lyrics.syncType === "LINE_SYNCED" || lyrics.syncType === "SYLLABLE_SYNCED") &&
      lines.every((line) => Number.isFinite(line.start)) &&
      lines.some((line) => line.start > 0);

    if (!synced) {
      return {
        Type: "Static",
        id: trackId,
        ...(source && { source }),
        Lines: sung.map((line) => ({ Text: line.text })),
      };
    }

    lines.sort((a, b) => a.start - b.start);
    const content = [];
    lines.forEach((line, i) => {
      if (isBreak(line.text)) return;
      // A line lasts until the next entry, breaks included, so Spicy Lyrics
      // still sees the gap and shows its interlude dots.
      const next = lines.slice(i + 1).find((other) => other.start > line.start);
      let end = line.end > line.start ? line.end : (next?.start ?? line.start + LAST_LINE_MS);
      if (next) end = Math.min(end, next.start);
      content.push({
        Type: "Vocal",
        OppositeAligned: false,
        Text: line.text,
        StartTime: line.start / 1000,
        EndTime: end / 1000,
      });
    });

    return {
      Type: "Line",
      id: trackId,
      ...(source && { source }),
      StartTime: content[0].StartTime,
      EndTime: content[content.length - 1].EndTime,
      Content: content,
    };
  }

  // Spicy Lyrics' wire format: [unique values, opcodes that point into them].
  function pack(root) {
    const values = [];
    const index = new Map();
    const stream = [];
    const pointer = (value) => {
      if (!index.has(value)) index.set(value, values.push(value) - 1);
      return index.get(value);
    };
    (function emit(node) {
      if (node === null || typeof node !== "object") {
        stream.push(pointer(node));
      } else if (Array.isArray(node)) {
        if (node.length === 0) stream.push(-4);
        else if (node.length === 1) stream.push(-5);
        else stream.push(-2, node.length);
        node.forEach(emit);
      } else {
        const keys = Object.keys(node);
        if (keys.length === 0) return void stream.push(-6);
        stream.push(-1, keys.length, ...keys.map(pointer));
        keys.forEach((key) => emit(node[key]));
      }
    })(root);
    return [values, stream];
  }

  // ---- Getting Spotify's lyrics ----

  async function getToken() {
    const platform = window.Spicetify?.Platform;
    try {
      const provider = platform?.AuthorizationAPI?._tokenProvider;
      const token = await provider?.getToken?.();
      if (token?.accessToken) return token.accessToken;
    } catch { /* try the next source */ }
    return (
      platform?.AuthorizationAPI?.getState?.()?.token?.accessToken ??
      platform?.Session?.accessToken
    );
  }

  async function getSpotifyLyrics(trackId, signal) {
    const token = await getToken();
    if (!token) throw new Error("no Spotify access token");
    const response = await nativeFetch.call(
      window,
      `${SPOTIFY_LYRICS}${encodeURIComponent(trackId)}?format=json&vocalRemoval=false&market=from_token`,
      {
        signal,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          "App-Platform": "WebPlayer", // what Spotify's own lyrics request sends
        },
      }
    );
    if (response.status === 404) return null; // Spotify has none either
    if (!response.ok) throw new Error(`Spotify answered HTTP ${response.status}`);
    return convert(await response.json(), trackId, "spt");
  }

  // ---- Getting LRCLIB's lyrics ----

  const normalize = (text) =>
    String(text ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
      .replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  // Drops only what doesn't change the recording. "Live" or "Acoustic" stays.
  const cleanTitle = (title) =>
    String(title ?? "")
      .replace(/\s*[([](?:feat|ft|featuring|with)\b\.?[^)\]]*[)\]]/gi, "")
      .replace(/\s+(?:feat|ft)\.\s.*$/i, "")
      .replace(/\s*(?:-\s*|[([])(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?[)\]]?\s*$/i, "")
      .trim();

  function getTrackInfo(trackId) {
    const item = window.Spicetify?.Player?.data?.item;
    if (item?.uri !== `spotify:track:${trackId}`) return null; // already skipped on
    const meta = item.metadata ?? {};
    const title = meta.title ?? item.name;
    const artists = (item.artists ?? []).map((artist) => artist?.name).filter(Boolean);
    if (!artists.length && meta.artist_name) artists.push(meta.artist_name);
    const durationMs = Number(meta.duration) || Number(item.duration?.milliseconds);
    if (!title || !artists.length || !durationMs) return null;
    return { title, artists, duration: durationMs / 1000 };
  }

  function pickMatch(entries, info) {
    const title = normalize(cleanTitle(info.title));
    const artists = info.artists.map(normalize).filter(Boolean);
    const gap = (entry) => Math.abs(entry.duration - info.duration);
    return entries
      .filter((entry) => {
        if (entry.instrumental || !(entry.syncedLyrics || entry.plainLyrics)) return false;
        if (!(gap(entry) <= MAX_DURATION_GAP_S)) return false;
        const by = normalize(entry.artistName);
        if (!artists.some((artist) => ` ${by} `.includes(` ${artist} `))) return false;
        // Some uploads put the artist in the title: "Song - Artist".
        const name = normalize(cleanTitle(entry.trackName));
        return name === title || artists.some((a) => name === `${title} ${a}` || name === `${a} ${title}`);
      })
      .sort((a, b) => Boolean(b.syncedLyrics) - Boolean(a.syncedLyrics) || gap(a) - gap(b))[0];
  }

  // LRC text ("[01:23.45]words") -> the shape Spotify uses, so convert() takes both.
  function parseLrc(text) {
    const lines = [];
    for (const row of text.split(/\r?\n/)) {
      const stamps = row.match(/^\s*(?:\[\d+:\d+(?:[.:]\d+)?\]\s*)+/)?.[0];
      if (!stamps) continue;
      const words = row.slice(stamps.length).replace(/<\d+:\d+(?:[.:]\d+)?>/g, "").replace(/\s+/g, " ").trim();
      for (const [, min, sec, fraction] of stamps.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
        lines.push({ startTimeMs: Math.round((min * 60 + Number(`${sec}.${fraction ?? 0}`)) * 1000), words });
      }
    }
    return lines;
  }

  async function getLrclibLyrics(trackId, signal) {
    const info = getTrackInfo(trackId);
    if (!info) return null;
    const title = cleanTitle(info.title);
    const searches = [
      { track_name: title, artist_name: info.artists[0] },
      { q: `${title} ${info.artists[0]}` }, // finds badly labelled uploads
    ];
    for (const search of searches) {
      const response = await nativeFetch.call(window, `${LRCLIB_SEARCH}?${new URLSearchParams(search)}`, { signal });
      if (!response.ok) throw new Error(`LRCLIB answered HTTP ${response.status}`);
      const entries = await response.json();
      const match = Array.isArray(entries) && pickMatch(entries, info);
      if (!match) continue;
      const synced = match.syncedLyrics ? parseLrc(match.syncedLyrics) : [];
      const lyrics = synced.length
        ? { syncType: "LINE_SYNCED", lines: synced }
        : { syncType: "UNSYNCED", lines: String(match.plainLyrics ?? "").split(/\r?\n/).map((words) => ({ words })) };
      return convert({ lyrics }, trackId);
    }
    return null;
  }

  // ---- Choosing between them ----

  async function findLyrics(trackId) {
    let unsynced = null;
    for (const [name, get] of [["Spotify", getSpotifyLyrics], ["LRCLIB", getLrclibLyrics]]) {
      try {
        const lyrics = await withTimeout((signal) => get(trackId, signal), name);
        if (lyrics?.Type === "Line") return { name, lyrics };
        if (lyrics) unsynced ??= { name, lyrics };
      } catch (error) {
        console.warn(TAG, `${name} failed:`, error);
      }
    }
    return unsynced;
  }

  async function withTimeout(get, name) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`${name} took too long`));
      }, TIMEOUT_MS);
    });
    try {
      return await Promise.race([get(controller.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- The hook ----

  function lyricsQueries(init) {
    if (typeof init?.body !== "string") return [];
    const queries = JSON.parse(init.body)?.queries;
    if (!Array.isArray(queries)) return [];
    return queries
      .map((query, i) => ({ id: String(i), operation: query?.operation, trackId: query?.variables?.id }))
      .filter((query) => query.operation === "lyrics" && /^[A-Za-z0-9]{22}$/.test(query.trackId));
  }

  async function fillGaps(response, init) {
    if (!response.ok) return response;
    const wanted = lyricsQueries(init);
    if (!wanted.length) return response;

    const answer = await response.clone().json();
    let changed = false;
    for (const { id, trackId } of wanted) {
      const result = answer?.queries?.find((job) => String(job?.operationId) === id)?.result;
      if (!result) continue;
      // 0 means Spicy Lyrics wants its own client check done first. Leave that to it.
      if (result.clientValidationState === 0) continue;
      const missing =
        result.httpStatus === 404 ||
        (result.httpStatus === 200 && (result.data === null || result.data === undefined || result.data === ""));
      if (!missing) continue;

      const found = await findLyrics(trackId);
      if (!found) {
        console.info(TAG, "No lyrics on Spotify or LRCLIB either:", trackId);
        continue;
      }
      const { name, lyrics } = found;
      result.httpStatus = 200;
      result.format = "json";
      result.data = pack(lyrics);
      changed = true;
      console.info(TAG, `Using ${lyrics.Type === "Line" ? "synced" : "unsynced"} lyrics from ${name}:`, trackId);
    }
    if (!changed) return response;

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(JSON.stringify(answer), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  window.fetch = async function fetch(input, init) {
    const response = await nativeFetch.apply(this ?? window, arguments);
    const url = typeof input === "string" ? input : (input?.url ?? String(input));
    if (!SPICY_QUERY.test(url) || !spicyExtrasOn()) return response;
    try {
      return await fillGaps(response, init);
    } catch (error) {
      console.warn(TAG, "Couldn't add lyrics:", error);
      return response;
    }
  };

  window.__spicySpotifyFallback = { convert, pack, findLyrics };
  console.info(TAG, "Ready");
})();

// ===================== "Lyrics" card in the Now Playing panel =====================
//
// Sits under Credits. "Add", or the word "Lyrics", opens an editor over the middle of
// Spotify, filled with the lyrics the song already has; closing it shows the page that
// was there. With no lyrics, they can be pasted in; "Open Genius" finds
// the song there. "Record" has a small player, and clicking a line as it's sung gives it
// that time, or with "Word by word" on, each click times a word. Lines can be a second voice, or adlibs that play
// along with the line above. Lyrics are saved in Spicy Lyrics' own Local DB, on this computer only.
// Spicy Lyrics checks that before anything online, and its Lyrics Manager lists them.
(function lyricsCard() {
  if (window.__lyricsCard) return;

  const TAG = "[Lyrics Card]";
  const CARD_ID = "lyrics-fallback-card";
  const DB_NAME = "spicylyrics";
  const STORE = "lyricsStore";
  const MARK = 'data-made-by="lyrics-card"'; // tells pasted lyrics from imported TTML files

  // ---- Spicy Lyrics' Local DB ----

  function openDb(name, storeName) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name); // no version: whatever Spicy Lyrics has
      request.onupgradeneeded = () => request.result.createObjectStore(storeName); // brand new, as it would
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }

  async function withStore(mode, run, name = DB_NAME, storeName = STORE) {
    const db = await openDb(name, storeName);
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const request = run(transaction.objectStore(storeName));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }

  const load = (uri) => withStore("readonly", (store) => store.get(uri));
  const save = (uri, ttml) => withStore("readwrite", (store) => store.put(ttml, uri));
  const remove = (uri) => withStore("readwrite", (store) => store.delete(uri));

  // ---- Pasted text <-> TTML ----

  const LAST_LINE_MS = 6000; // how long the last line stays lit
  const BREAK_MS = 12000; // a longer wait for the next line is a break in the singing...
  const BEFORE_BREAK_MS = 6000; // ...so the line ends here, and Spicy Lyrics shows its dots

  function cleanPaste(text) {
    return text
      .replace(/[\u200B\u2060\uFEFF]/g, "")
      .split(/\r\n|\r|\n/)
      .map((line) => tidySplits(line.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()))
      .filter((line) =>
        line &&
        !/^\[[^\]]*\]$/.test(line) && // "[Verse 1]"
        !/^(?:\d+\s*contributors?|you might also like|\d*\s*embed)$/i.test(line)); // page furniture
  }

  const escapeXml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // "01:02.345", as in other Spicy Lyrics files.
  function timestamp(ms) {
    const all = Math.max(0, Math.round(ms));
    const two = (number) => String(number).padStart(2, "0");
    const hours = Math.floor(all / 3600000);
    return `${hours ? `${two(hours)}:` : ""}${two(Math.floor(all / 60000) % 60)}:${((all % 60000) / 1000).toFixed(3).padStart(6, "0")}`;
  }

  // Names with commas between them, though not in "Sammy Davis, Jr."
  function cleanWriters(names) {
    const seen = new Set();
    return names
      .flatMap((name) => String(name ?? "").split(/[,;\n](?!\s*(?:Jr|Sr|II|III|IV)\b)/i))
      .map((name) => name.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim())
      .filter((name) => name && !seen.has(name.toLowerCase()) && seen.add(name.toLowerCase()));
  }

  // The editor works with { lines, byWord, writers }. Writers are the names of the people
  // who wrote the song, or null if nobody has looked yet. Each line is
  //   text:  with a "|" wherever a word is split into syllables: "beau|ti|ful"
  //   start: when it begins, in ms, or null if nobody has timed it yet
  //   words: when each of its words, or syllables, begins, or null to estimate them
  //   end:   when its last word stops, or null to estimate it
  //   voice: MAIN, SECOND (shown on the other side) or ADLIB (small, under the line before)
  // Lines are never changed in place, so Undo can keep old lists.
  const MAIN = 0;
  const SECOND = 1;
  const ADLIB = 2;
  const newLine = (text) => ({ text, start: null, words: null, end: null, voice: MAIN });

  const GUESS = "data-guess"; // on lines nobody has timed yet
  const VOICE = "data-voice"; // remembers the voice in line timing, which can't show it
  const ORDER = "data-order"; // and which line an adlib is under, as they're written by time
  const SPLIT = "data-split"; // and the text with its syllable splits
  const BARE = "data-bare"; // on background lines that got their brackets from toTtml

  // An adlib needs a line to belong to.
  const settle = (lines) =>
    (lines[0]?.voice === ADLIB ? [{ ...lines[0], voice: MAIN }, ...lines.slice(1)] : lines);

  // By time, with adlibs staying under their line. Only once everything is timed.
  function sortLines(lines) {
    if (lines.some((line) => line.start === null)) return lines;
    const groups = [];
    for (const line of settle(lines)) {
      if (line.voice === ADLIB) groups[groups.length - 1].push(line);
      else groups.push([line]);
    }
    return groups.sort((a, b) => a[0].start - b[0].start).flat();
  }

  // Spicy Lyrics needs a time on every line, so lines still without one are spread
  // evenly between the timed ones around them, or up to the end of the song.
  function fillGaps(starts, durationMs) {
    const filled = [...starts];
    for (let i = 0; i < filled.length; i++) {
      if (filled[i] !== null) continue;
      const before = i ? filled[i - 1] : 0;
      const next = starts.findIndex((start, j) => j > i && start !== null);
      const count = (next < 0 ? filled.length : next) - i;
      const until = next >= 0 ? starts[next] : Number.isFinite(durationMs) ? durationMs : before + (count + 1) * 4000;
      const step = Math.max(1, (until - before) / (count + 1));
      filled[i] = Math.round(before + step);
    }
    return filled;
  }

  // ---- Words ----

  const SYLLABLE_MS = 400; // estimated words are never slower than this, so a line can end early
  const LAST_WORD = 1.5; // singers tend to draw out the last word: it gets this much more time...
  const HOLD_MS = 600; // ...and up to this much on top, if nothing follows straight away
  const REAL_WORDS = "data-words"; // on lines whose word times aren't estimates
  const REAL_END = "data-end"; // on lines whose end isn't an estimate

  // "glued" words have no space after them: Chinese and Japanese, which are split by
  // character, and syllables, which are "split" too.
  const SINGLE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u;
  function splitWords(line) {
    const words = [];
    for (const chunk of line.split(" ")) {
      const kept = [];
      for (const piece of chunk.split("|")) {
        const parts = piece.match(
          /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|[^\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]+/gu) ?? [];
        parts.forEach((text, n) => {
          const before = kept[kept.length - 1];
          // Punctuation next to a character or syllable belongs to it.
          const isWord = (part) => /[\p{L}\p{N}]/u.test(part);
          if (before && (!isWord(text) || (!n && !isWord(before.text)))) { before.text += text; return; }
          if (before) before.split = !n && !SINGLE.test(before.text) && !SINGLE.test(text);
          kept.push({ text, split: false });
        });
      }
      kept.forEach(({ text, split }, i) => words.push({ text, split, glued: i < kept.length - 1 }));
    }
    return words;
  }

  const plain = (text) => text.replace(/\|/g, "");
  // Leaves out every "|" that doesn't split a word.
  function tidySplits(text) {
    if (!text.includes("|")) return text;
    const words = splitWords(text);
    return words.map((word, i) => word.text + (word.split ? "|" : word.glued || i === words.length - 1 ? "" : " ")).join("");
  }

  // Pieces of a line that follow each other without a space are syllables of one word.
  function joinPieces(pieces) {
    let text = "";
    let before = null;
    for (const piece of pieces) {
      if (!piece.text) continue;
      const timed = Number.isFinite(piece.start);
      if (before && timed && !/\s$/.test(text) && !/^\s/.test(piece.text)) text += "|";
      text += piece.text;
      before = timed;
    }
    return text;
  }

  // A first guess at where an English word splits: before the consonant that starts a
  // syllable, with sounds like "th" and "str" kept whole.
  const ONSET = /(?:[cs]h|th|ph|wh|qu|(?:s[ptck]|[bcdfgkptw])r|[bcfgkps]l|s[ptckmnw]|tw|[^aeiou])$/;
  function guessSyllables(word) {
    if (word.includes("|") || !/^[^\p{L}]*[a-zA-Z\u00C0-\u024F'’]+[^\p{L}]*$/u.test(word)) return word;
    const letters = word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    if (letters.length !== word.length) return word;
    const vowels = [...letters.matchAll(/[aeiou]+y?|(?<=[^aeiouy])y/g)]
      .map((match) => ({ from: match.index, to: match.index + match[0].length }))
      .filter(({ from }, i, all) => { // endings that aren't sung
        if (!i || i < all.length - 1) return true;
        const end = letters.slice(from).replace(/[^a-z]+$/, "");
        const lead = letters.slice(0, from);
        if (end === "e") return /[^aeiou]l$/.test(lead); // "lit-tle", but "time"
        if (end === "es") return /(?:[sxz]|[cs]h|[cg])$/.test(lead);
        if (end === "ed") return /[td]$/.test(lead);
        return true;
      });
    const cuts = vowels.slice(1).map((vowel, i) => {
      const between = letters.slice(vowels[i].to, vowel.from);
      if (/'|’/.test(between)) return null;
      if (between.length < 2) return vowel.from - between.length;
      if (letters.slice(vowel.from - 1).replace(/[^a-z]+$/, "") === "le") return vowel.from - 2; // "lit-tle"
      const onset = /^(?:ck|ng)$/.test(between) ? "" : ONSET.exec(between)?.[0] ?? "";
      return vowel.from - (onset.length === between.length && !/^(?:[cs]h|th|ph|wh|qu|.[rl])$/.test(between) ? 1 : onset.length);
    }).filter((cut) => cut > 0);
    return [0, ...cuts].map((cut, i) => word.slice(cut, cuts[i])).join("|");
  }
  const guessSplits = (text) => tidySplits(text.split(" ").map(guessSyllables).join(" "));

  // Typing in the text box, which shows no splits, leaves them on the words that didn't change.
  function carrySplits(old, text) {
    if (text.includes("|") || !old.includes("|")) return text;
    const from = old.split(" ");
    const to = text.split(" ");
    return from.length === to.length ? to.map((word, i) => (plain(from[i]) === word ? from[i] : word)).join(" ") : text;
  }

  // The same line with other text or splits. Words that are still there keep their times,
  // and new syllables share out the time of their word.
  function retime(line, text) {
    if (!line.words) return { ...line, text };
    const byWord = (list) => {
      const groups = [[]];
      for (const word of list) {
        groups[groups.length - 1].push(word);
        if (!word.glued) groups.push([]);
      }
      return groups.filter((group) => group.length);
    };
    const words = splitWords(text);
    if (splitWords(line.text).length !== line.words.length) return { ...line, text, words: null };
    const from = byWord(timeWords(line.text, line.start, Infinity, line.words, line.end));
    const to = byWord(words);
    if (from.length !== to.length) return { ...line, text, words: words.length === line.words.length ? line.words : null };
    const times = to.flatMap((group, g) => {
      const old = from[g];
      if (old.length === group.length) return old.map((word) => word.start);
      const known = new Map([[0, old[0].start]]); // by how many letters come before
      const join = (list) => list.map((word) => word.text).join("");
      const size = join(group).length;
      if (join(old) === join(group)) {
        let at = 0;
        for (const word of old) { known.set(at, word.start); at += word.text.length; }
      }
      // An estimated last word isn't drawn out: its syllables would come too late.
      const last = old[old.length - 1];
      const until = g === from.length - 1 && line.end === null
        ? Math.min(last.end, last.start + syllables(last.text) * SYLLABLE_MS) : last.end;
      known.set(size, until);
      const points = [...known].sort((a, b) => a[0] - b[0]);
      let at = 0;
      return group.map((word) => {
        const n = points.findLastIndex(([letter]) => letter <= at);
        const [[a, start], [b, end]] = [points[n], points[n + 1]];
        const time = Math.round(start + ((at - a) / (b - a)) * (end - start));
        at += word.text.length;
        return time;
      });
    });
    for (let i = 1; i < times.length; i++) times[i] = Math.max(times[i], times[i - 1] + 20);
    return { ...line, text, words: times, end: line.end > times[times.length - 1] ? line.end : null };
  }

  function syllables(word) {
    const plain = word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    const vowels = plain.match(/[aeiouy]+/g)?.length ?? 0;
    if (!vowels) return Math.max(1, Math.round((plain.match(/\p{L}/gu)?.length ?? 0) / 3));
    return vowels > 1 && /[^aeiouy]e[^\p{L}]*$/u.test(plain) ? vowels - 1 : vowels; // silent "e"
  }

  const wordLengths = (words) =>
    words.map((word, i) => syllables(word.text) * (i === words.length - 1 ? LAST_WORD : 1));
  const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);

  // How long a line takes if nothing cuts it short.
  const naturalLength = (text) => sum(wordLengths(splitWords(text))) * SYLLABLE_MS + HOLD_MS;

  // -> [{ text, glued, start, end }]. known: the words' real start times, and realEnd:
  // when the last word really stops, if there are any.
  function timeWords(line, start, end, known, realEnd = null) {
    const words = splitWords(line);
    let starts;
    let last;
    if (known?.length === words.length) {
      starts = known;
      const from = known[known.length - 1];
      last = realEnd ?? Math.max(from + 300, Math.min(end, from + 1500));
    } else {
      const lengths = wordLengths(words);
      const each = Math.min(((realEnd ?? end) - start) / sum(lengths), SYLLABLE_MS);
      let at = start;
      starts = lengths.map((length) => { const from = at; at += length * each; return Math.round(from); });
      last = Math.round(realEnd ?? Math.min(end, at + HOLD_MS));
    }
    return words.map((word, i) => ({
      ...word,
      start: starts[i],
      end: Math.max(starts[i] + 1, starts[i + 1] ?? last),
    }));
  }

  // Where each word of a line starts, from timed pieces of the same text.
  function wordStarts(line, pieces, lineStart) {
    const at = []; // for every character that isn't a space
    for (const { text, start } of pieces) {
      for (const character of text) if (!/[\s\u200B\u2060\uFEFF\u0000-\u001F\u007F]/.test(character)) at.push(start);
    }
    let read = 0;
    const starts = splitWords(line).map((word) => {
      const start = at[read];
      read += [...word.text].length;
      return start;
    });
    if (read !== at.length || !Number.isFinite(lineStart) || !starts.every(Number.isFinite)) return null;
    starts[0] = lineStart;
    for (let i = 1; i < starts.length; i++) starts[i] = Math.max(starts[i], starts[i - 1] + 20);
    return starts.map(Math.round);
  }

  // ---- When everything plays ----

  // -> for each line { start, lineEnd, end, words, guess, realWords, realEnd }, or null if
  // nothing is timed. lineEnd is for line timing, end for word timing.
  function layOut(lines, durationMs) {
    if (!lines.some((line) => line.start !== null)) return null;
    const place = (line, start, lineEnd) => {
      const known = line.start !== null;
      const words = known && line.words?.length === splitWords(line.text).length ? line.words : null;
      const realEnd = known ? line.end : null;
      const timed = timeWords(line.text, start, lineEnd, words, realEnd);
      const last = timed[timed.length - 1].end;
      return {
        start, lineEnd: realEnd ?? lineEnd, words: timed, guess: !known, realWords: Boolean(words), realEnd: realEnd !== null,
        end: realEnd === null ? Math.max(lineEnd, last) : last,
      };
    };

    const plan = [];
    const leads = lines.map((_, i) => i).filter((i) => lines[i].voice !== ADLIB);
    const starts = fillGaps(leads.map((i) => lines[i].start), durationMs);
    leads.forEach((i, n) => {
      const start = starts[n];
      const { text, voice } = lines[i];
      const nextStart = (sameVoice) => {
        const after = starts.filter((other, m) => other > start && (lines[leads[m]].voice === voice) === sameVoice);
        return after.length ? Math.min(...after) : undefined;
      };
      let end = nextStart(true) ?? Math.max(start + 500, Math.min(start + LAST_LINE_MS, durationMs));
      // The other voice doesn't cut this one off: it may still be singing.
      const other = nextStart(false);
      if (other < end) end = Math.min(end, Math.max(other, Math.round(start + naturalLength(text))));
      if (end - start > BREAK_MS) end = start + BEFORE_BREAK_MS;
      plan[i] = place(lines[i], start, end);
    });
    let lead = null;
    lines.forEach((line, i) => {
      if (line.voice !== ADLIB) { lead = plan[i]; return; }
      const start = line.start ?? Math.round((lead.start + lead.end) / 2);
      plan[i] = place(line, start, Math.round(start + naturalLength(line.text)));
    });
    return plan;
  }

  // ---- Reading and writing TTML ----

  // Laid out like the files of Spicy Lyrics' own TTML Tool, plus the data- marks, which only
  // this editor reads.
  //
  // Spicy Lyrics shows voices and adlibs in word timing only. In line timing they are
  // written as ordinary lines, marked so that they come back here.
  function toTtml({ lines, byWord, writers }, durationMs = Infinity) {
    const plan = layOut(lines, durationMs);
    const wordy = Boolean(plan && byWord);
    const marks = (part) =>
      `${part.guess ? ` ${GUESS}="1"` : ""}${wordy && part.realWords ? ` ${REAL_WORDS}="1"` : ""}` +
      `${part.realEnd ? ` ${REAL_END}="1"` : ""}`;
    const split = ({ text }) => (text.includes("|") ? ` ${SPLIT}="${escapeXml(text).replace(/"/g, "&quot;")}"` : "");
    const spans = ({ words }, brackets = false) => words.map((word, j) => {
      const text = `${brackets && !j ? "(" : ""}${word.text}${brackets && j === words.length - 1 ? ")" : ""}`;
      return `<span begin="${timestamp(word.start)}" end="${timestamp(word.end)}">${escapeXml(text)}</span>` +
        (word.glued || j === words.length - 1 ? "" : " ");
    }).join("");
    let count = 0;
    const key = (line) => `ttm:agent="${line.voice === SECOND ? "v2" : "v1"}" itunes:key="L${++count}"`;

    let paragraphs;
    if (!plan) {
      paragraphs = lines.map((line) => `<p ${key(line)}${line.voice ? ` ${VOICE}="${line.voice}"` : ""}${split(line)}>${escapeXml(plain(line.text))}</p>`);
    } else if (!wordy) {
      paragraphs = lines
        .map((line, i) => ({ line, i, part: plan[i] }))
        .sort((a, b) => a.part.start - b.part.start)
        .map(({ line, i, part }) =>
          `<p begin="${timestamp(part.start)}" end="${timestamp(part.lineEnd)}" ${key(line)}${marks(part)}` +
          `${line.voice ? ` ${VOICE}="${line.voice}"` : ""} ${ORDER}="${i}"${split(line)}>${escapeXml(plain(line.text))}</p>`);
    } else {
      const groups = []; // lines with their adlibs. Two voices needn't be listed in order.
      lines.forEach((line, i) => {
        const part = plan[i];
        if (line.voice === ADLIB) {
          const bare = !inBrackets(plain(line.text));
          groups[groups.length - 1].inside += ` <span ttm:role="x-bg" begin="${timestamp(part.words[0].start)}" ` +
            `end="${timestamp(part.end)}"${marks(part)}${bare ? ` ${BARE}="1"` : ""}>${spans(part, bare)}</span>`;
        } else {
          groups.push({ line, part, inside: spans(part) });
        }
      });
      paragraphs = groups.sort((a, b) => a.part.start - b.part.start).map(({ line, part, inside }) =>
        `<p begin="${timestamp(part.start)}" end="${timestamp(part.end)}" ${key(line)}${marks(part)}>${inside}</p>`);
    }
    const begin = plan && Math.min(...plan.map((part) => part.start));
    const end = plan && Math.max(...plan.map((part) => (wordy ? part.end : part.lineEnd)));
    const names = cleanWriters(writers ?? []);
    return (
      '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" ' +
      'xmlns:itunes="http://music.apple.com/lyric-ttml-internal" ' +
      `itunes:timing="${wordy ? "Word" : plan ? "Line" : "None"}" ${MARK}>` +
      '<head><metadata><ttm:agent type="person" xml:id="v1"/>' +
      (lines.some((line) => line.voice === SECOND) ? '<ttm:agent type="person" xml:id="v2"/>' : "") +
      (names.length
        ? '<iTunesMetadata xmlns="http://music.apple.com/lyric-ttml-internal"><songwriters>' +
          `${names.map((name) => `<songwriter>${escapeXml(name)}</songwriter>`).join("")}</songwriters></iTunesMetadata>`
        : "") +
      "</metadata></head>" +
      (plan
        ? `<body dur="${timestamp(end)}"><div begin="${timestamp(begin)}" end="${timestamp(end)}">`
        : "<body><div>") +
      `${paragraphs.join("")}</div></body></tt>`
    );
  }

  const isOurs = (ttml) => typeof ttml === "string" && ttml.includes(MARK);

  // [{ text, start in ms, pieces, end, voice }] -> { lines, byWord }. Drops the lines
  // cleanPaste would. pieces: [{ text, start }], if the words have times of their own.
  function toDraft(rows, byWord = false) {
    const lines = rows.map((row) => {
      const text = cleanPaste(String(row.text ?? "").replace(/\s+/g, " "))[0];
      if (!text) return null;
      const start = Number.isFinite(row.start) ? Math.round(row.start) : null;
      return {
        text,
        start,
        words: row.pieces && start !== null ? wordStarts(text, row.pieces, start) : null,
        end: start !== null && row.end > start ? Math.round(row.end) : null,
        voice: row.voice ?? MAIN,
      };
    }).filter(Boolean);
    return { lines: sortLines(settle(lines)), byWord };
  }

  // "1:02.5", "62.5" or "62.5s" -> ms
  const ttmlTime = (value) =>
    value ? value.replace(/s$/, "").split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000 : NaN;

  const inBrackets = (text) => /^\(.*\)$/.test(text);

  function fromTtml(ttml) {
    const doc = new DOMParser().parseFromString(ttml, "application/xml");
    const ours = isOurs(ttml);
    const role = (span) => span.getAttribute("ttm:role") ?? "";
    for (const span of [...doc.getElementsByTagName("span")]) {
      if (/^x-(?:translation|roman)/.test(role(span))) span.remove();
    }
    // One line, or one adlib.
    const read = (element, voice) => {
      const estimated = (mark) => ours && !element.hasAttribute(mark);
      const timed = [...element.querySelectorAll("span[begin]")];
      const pieces = [];
      const texts = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const span = texts.currentNode.parentElement.closest("span[begin]");
        pieces.push({ text: plain(texts.currentNode.data), start: ttmlTime(span?.getAttribute("begin")) });
      }
      if (ours && element.hasAttribute(BARE) && pieces.length) {
        pieces[0].text = pieces[0].text.replace(/^\(/, "");
        pieces[pieces.length - 1].text = pieces[pieces.length - 1].text.replace(/\)$/, "");
      }
      const ends = timed.map((span) => ttmlTime(span.getAttribute("end"))).filter(Number.isFinite);
      return {
        text: (ours && element.getAttribute(SPLIT)) || joinPieces(pieces),
        start: element.hasAttribute(GUESS) ? NaN : ttmlTime(element.getAttribute("begin") ?? timed[0]?.getAttribute("begin")),
        pieces: estimated(REAL_WORDS) ? null : pieces,
        end: estimated(REAL_END) ? NaN
          : ends.length ? Math.max(...ends)
          : ours ? ttmlTime(element.getAttribute("end")) : NaN,
        voice,
      };
    };
    const order = (p) => Number(p.getAttribute(ORDER)); // 0 for all of them if there is none
    const rows = [...doc.getElementsByTagName("p")].sort((a, b) => order(a) - order(b)).flatMap((p) => {
      const adlibs = [...p.getElementsByTagName("span")].filter((span) => role(span) === "x-bg");
      for (const span of adlibs) span.remove();
      const agent = p.closest("[*|agent]")?.getAttribute("ttm:agent");
      const lead = read(p, Number(p.getAttribute(VOICE)) || (/^v2(?:000)?$/.test(agent ?? "") ? SECOND : MAIN));
      return [lead, ...adlibs.map((span) => read(span, lead.text.trim() ? ADLIB : lead.voice))];
    });
    const timing = doc.documentElement.getAttribute("itunes:timing");
    const writers = cleanWriters([...doc.getElementsByTagName("songwriter")].map((writer) => writer.textContent));
    return {
      ...toDraft(rows, timing ? timing === "Word" : rows.some((row) => row.pieces?.some((piece) => piece.start >= 0))),
      writers: writers.length ? writers : null,
    };
  }

  // ---- Lyrics the song already has ----

  const joinSyllables = (group) =>
    (group?.Syllables ?? []).map((s) => `${plain(s.Text ?? "")}${s.IsPartOfWord ? "|" : " "}`).join("").trim();

  // Spicy Lyrics' own format -> { lines, byWord }. findExisting adds the writers.
  function fromSpicy(lyrics) {
    if (lyrics?.Type === "Static") return toDraft((lyrics.Lines ?? []).map((line) => ({ text: line.Text })));
    const read = (group, voice) => {
      const pieces = (group.Syllables ?? []).map((s) => ({ text: plain(s.Text ?? ""), start: s.StartTime * 1000 }));
      let text = joinSyllables(group);
      if (voice === ADLIB && text && !inBrackets(text)) {
        text = `(${text})`; // as lyrics sites write them
        pieces.unshift({ text: "(", start: pieces[0].start });
        pieces.push({ text: ")", start: pieces[pieces.length - 1].start });
      }
      const ends = (group.Syllables ?? []).map((s) => s.EndTime * 1000).filter(Number.isFinite);
      return { text, start: pieces[0]?.start ?? group.StartTime * 1000, pieces, end: ends.length ? Math.max(...ends) : NaN, voice };
    };
    return toDraft((lyrics?.Content ?? []).flatMap((line) => {
      const voice = line.OppositeAligned ? SECOND : MAIN;
      if (!line.Lead) return [{ text: line.Text, start: line.StartTime * 1000, voice }];
      const lead = read(line.Lead, voice);
      return [lead, ...(line.Background ?? []).map((group) => read(group, lead.text ? ADLIB : voice))];
    }), lyrics?.Type === "Syllable");
  }

  const pairs = (text) => {
    const letters = [...` ${text.toLowerCase()} `];
    return letters.slice(1).map((letter, i) => letters[i] + letter);
  };
  // 0 to 1, by the letter pairs two lines share.
  function likeness(a, b) {
    const left = [...b];
    let shared = 0;
    for (const pair of a) {
      const at = left.indexOf(pair);
      if (at >= 0) { left.splice(at, 1); shared++; }
    }
    return (2 * shared) / (a.length + b.length);
  }

  // Gives edited text the timing of the lines it came from. Lines that didn't change
  // keep it, and so do lines with a fixed typo. New lines have none.
  function keepTiming(old, texts) {
    // Leave out what's the same at both ends, so typing in a long song stays quick.
    const same = (line, text) => line.text === text || plain(line.text) === text;
    let top = 0;
    while (top < old.length && top < texts.length && same(old[top], texts[top])) top++;
    let bottom = 0;
    while (bottom < old.length - top && bottom < texts.length - top &&
      same(old[old.length - 1 - bottom], texts[texts.length - 1 - bottom])) bottom++;
    const from = old.slice(top, old.length - bottom);
    const to = texts.slice(top, texts.length - bottom);

    // The best way to pair the rest up, in order.
    const fromPairs = from.map((line) => pairs(plain(line.text)));
    const toPairs = to.map((text) => pairs(plain(text)));
    const match = from.map((line, i) => to.map((text, j) => {
      const alike = same(line, text) ? 1 : likeness(fromPairs[i], toPairs[j]);
      return alike >= 0.5 ? alike : -1;
    }));
    const best = Array.from({ length: from.length + 1 }, () => new Array(to.length + 1).fill(0));
    for (let i = from.length - 1; i >= 0; i--) {
      for (let j = to.length - 1; j >= 0; j--) {
        best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], match[i][j] + best[i + 1][j + 1]);
      }
    }
    const lines = [];
    const reuse = (line, text) => retime(line, carrySplits(line.text, text));
    let gone = []; // old lines and new texts since the last pair
    let added = [];
    const flush = () => {
      const rewritten = gone.length === added.length; // as many lines as before, in the same place
      added.forEach((text, n) => lines.push(rewritten ? reuse(gone[n], text) : newLine(text)));
      gone = [];
      added = [];
    };
    let i = 0;
    let j = 0;
    while (i < from.length || j < to.length) {
      if (i < from.length && j < to.length && match[i][j] > 0 && best[i][j] === match[i][j] + best[i + 1][j + 1]) {
        flush();
        lines.push(reuse(from[i++], to[j++]));
      } else if (j >= to.length || (i < from.length && best[i][j] === best[i + 1][j])) gone.push(from[i++]);
      else added.push(to[j++]);
    }
    flush();
    return settle([...old.slice(0, top), ...lines, ...old.slice(old.length - bottom)]);
  }

  // What Spicy Lyrics loaded for the song, whatever the source, is in its cache.
  // A song it hasn't shown yet is looked up on Spotify and LRCLIB.
  async function findExisting(song) {
    const trackId = /^spotify:track:([A-Za-z0-9]{22})$/.exec(song.uri)?.[1];
    if (!trackId) return null;
    const usable = (lyrics) => {
      const writers = cleanWriters([lyrics?.SongWriters ?? []].flat());
      const draft = { ...fromSpicy(lyrics), writers: writers.length ? writers : null };
      return draft.lines.length ? draft : null;
    };
    try {
      const cached = await caches.match(`/${trackId}`, { cacheName: "SpicyLyrics_LyricsStore_g1" });
      const draft = cached && usable((await cached.json())?.Content);
      if (draft) return draft;
    } catch (error) {
      console.warn(TAG, "Couldn't read Spicy Lyrics' cache:", error);
    }
    const found = await window.__spicySpotifyFallback?.findLyrics(trackId);
    return found ? usable(found.lyrics) : null;
  }

  // The names Spotify lists under Composition & Lyrics when you open a song's credits.
  async function findWriters(song) {
    const graph = window.Spicetify?.GraphQL;
    if (!/^spotify:track:/.test(song.uri) || !graph?.Request) return [];
    // Spotify only defines its request once the credits were opened.
    const request = graph.Definitions?.queryTrackCreditsGroupedModal ?? {
      name: "queryTrackCreditsGroupedModal",
      operation: "query",
      sha256Hash: "c5ac6204bd7548b8c191923166af82bd119ae3ac6d775354d56ed0dbe54bba3d",
      value: null,
    };
    const answer = await graph.Request(request, {
      trackUri: song.uri, contributorsLimit: 100, contributorsOffset: 0, enableAiDisclosure: false,
    });
    const people = answer?.data?.trackUnion?.creditsTrait?.contributors?.items ?? [];
    return cleanWriters(people
      .filter(({ role, roleGroup }) =>
        /composition|lyrics/i.test(roleGroup?.name ?? "") || /\b(?:composer|lyricist|(?:song)?writer|author)\b/i.test(role ?? ""))
      .map(({ name }) => name));
  }

  // ---- Small DOM helpers ----

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  function makeButton(text, onClick, extraClass = "") {
    // "secondary" in the name lets themes style it like Spotify's own pill buttons.
    const button = make("button", `lyrics-card-secondary ${extraClass}`.trim(), text);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
  }

  function currentSong() {
    const item = window.Spicetify?.Player?.data?.item;
    if (!/^spotify:(?:track|local):/.test(item?.uri ?? "")) return null;
    const title = item.metadata?.title ?? item.name;
    const artist = item.artists?.[0]?.name ?? item.metadata?.artist_name ?? "";
    const duration = Number(item.metadata?.duration) || Number(item.duration?.milliseconds) || Infinity;
    return title ? { uri: item.uri, title, artist, duration } : null;
  }

  const openGenius = (song) =>
    window.open(`https://genius.com/search?q=${encodeURIComponent(`${song.artist} ${song.title}`.trim())}`, "_blank");

  // ---- The panel over the middle of Spotify ----

  let closeEditor = () => {};

  // Covers the page without touching it, so closing shows it just as it was.
  function openPanel(name, content) {
    closeEditor();
    const host = document.querySelector(".Root__main-view");
    if (!host) {
      window.Spicetify.PopupModal.display({ title: name, content, isLarge: true });
      closeEditor = () => window.Spicetify.PopupModal.hide();
      return;
    }
    if (getComputedStyle(host).position === "static") host.style.position = "relative";
    host.classList.add("lyrics-card-open");

    const panel = make("div", "lyrics-card-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", name);
    const bar = make("div", "lyrics-card-bar");
    const closeButton = make("button", "lyrics-card-close", "✕");
    closeButton.type = "button";
    closeButton.title = "Close (Esc)";
    closeButton.setAttribute("aria-label", "Close");
    closeButton.addEventListener("click", () => close());
    bar.append(make("h1", "", name), closeButton);
    const scroll = make("div", "lyrics-card-scroll");
    scroll.append(content);
    panel.append(bar, scroll);
    host.append(panel);

    const onKey = (event) => {
      if (event.key !== "Escape" || event.target.classList?.contains("lyrics-card-new")) return;
      event.preventDefault();
      event.stopImmediatePropagation(); // whatever is underneath stays open
      close();
    };
    let open = true;
    const close = () => {
      if (!open) return;
      open = false;
      content.dispatchEvent(new Event("leave"));
      refresh(true);
      window.removeEventListener("keydown", onKey, true);
      unlisten?.();
      panel.remove();
      if (!host.querySelector(".lyrics-card-panel")) host.classList.remove("lyrics-card-open");
    };
    window.addEventListener("keydown", onKey, true);
    // Going to another page shows that page.
    const unlisten = window.Spicetify.Platform?.History?.listen?.(() => close());
    closeEditor = close;
  }

  // ---- The editor ----

  // Kept on disk by song uri until they are saved, so a restart doesn't lose them.
  function store(name) {
    const key = (uri) => `lyrics-card:${name}:${uri}`;
    return {
      get(uri) {
        try {
          return JSON.parse(localStorage.getItem(key(uri))) ?? undefined;
        } catch {
          return undefined;
        }
      },
      set(uri, value) {
        try {
          localStorage.setItem(key(uri), JSON.stringify(value));
        } catch (error) {
          fail("Couldn't keep your unsaved lyrics. Press Save before you leave", error);
        }
      },
      delete: (uri) => localStorage.removeItem(key(uri)),
    };
  }
  const drafts = store("draft"); // { lines, byWord, writers } from the timing screen

  const untimed = (lines) => lines.filter((line) => line.start === null).length;

  // file: one to open right away, as if it was imported
  async function openEditor(song, file = null) {
    let existing;
    try {
      existing = await load(song.uri);
    } catch (error) {
      return fail("Couldn't open Spicy Lyrics' saved lyrics", error);
    }

    const content = make("div", "lyrics-card-editor");
    // Spicetify closes the popup on a click whose target is no longer inside it, and some
    // buttons here replace the whole screen, themselves included.
    content.addEventListener("click", (event) => event.stopPropagation());

    let draft = drafts.get(song.uri);
    let from = draft ?? (existing ? fromTtml(existing) : { lines: [], byWord: null });
    if (!draft && untimed(from.lines) === from.lines.length) from = { ...from, byWord: null }; // as last time

    async function finish(change, message, more = "") {
      try {
        await change();
      } catch (error) {
        fail("Couldn't change the lyrics", error);
        // Spotify's own notification is easy to miss, so say it here too.
        content.querySelector(".lyrics-card-error")?.remove();
        content.prepend(make("p", "lyrics-card-error", `Couldn't save: ${error?.message || error}`));
        return;
      }
      drafts.delete(song.uri);
      updateFolder(song.uri);
      refresh(true);
      content.replaceChildren(
        make("p", "lyrics-card-song", message),
        make("p", "lyrics-card-note",
          `${more}Spicy Lyrics picks this up the next time the song plays. To see it now, reload Spotify's window.`));
      const after = make("div", "lyrics-card-buttons");
      after.append(
        makeButton("Reload now", () => window.location.reload()),
        makeButton("Done", () => closeEditor(), "lyrics-card-primary"));
      content.append(after);
    }

    const focus = timeLines(song, from, content, {
      isDraft: Boolean(draft),
      notice: draft
        ? "Your unsaved changes are still here. Press Save to keep them."
        : existing && !isOurs(existing)
          ? "This song already has a lyrics file you imported in Spicy Lyrics. Saving here replaces it."
          : null,
      // Nothing to show yet: what does the song already have?
      lookUp: from.lines.length || existing || file ? null : () => findExisting(song),
      file,
      findWriters: () => findWriters(song),
      save(edited) {
        const { lines, byWord } = edited;
        const left = untimed(lines);
        return finish(
          () => save(song.uri, toTtml(edited, song.duration)),
          left === lines.length ? "Lyrics saved" : byWord ? "Word-timed lyrics saved" : "Timed lyrics saved",
          left && left < lines.length
            ? `${left === 1 ? "1 line isn't" : `${left} lines aren't`} timed yet, so Spicy Lyrics shows ${left === 1 ? "it" : "them"} at a rough guess. Press Edit on the card to carry on. `
            : "");
      },
      remove: isOurs(existing) ? () => finish(() => remove(song.uri), "Lyrics removed") : null,
      discard() {
        drafts.delete(song.uri);
        openEditor(song);
      },
    });
    openPanel(existing ? "Edit lyrics" : "Add lyrics", content);
    focus();
  }

  // ---- Lyrics files ----

  // "[01:23.45]words", or "[01:23.45]<01:23.45>each <01:24.00>word". A time without words
  // is where the line before it ends.
  function fromLrc(text) {
    const ms = (minutes, secs) => (Number(minutes) * 60 + Number(secs.replace(":", "."))) * 1000;
    const rows = [];
    for (const row of text.split(/\r\n|\r|\n/)) {
      const stamps = row.match(/^\s*(?:\[\d+:\d+(?:[.:]\d+)?\]\s*)+/)?.[0];
      if (!stamps) continue;
      const [lead, ...rest] = row.slice(stamps.length).split(/<(\d+):(\d+(?:[.:]\d+)?)>/);
      const pieces = lead.trim() ? [{ text: plain(lead), start: NaN }] : [];
      for (let i = 0; i < rest.length; i += 3) pieces.push({ text: plain(rest[i + 2]), start: ms(rest[i], rest[i + 1]) });
      const times = [...stamps.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)].map((stamp) => ms(stamp[1], stamp[2]));
      const byWord = rest.length > 0 && times.length === 1;
      const last = pieces[pieces.length - 1];
      for (const start of times) {
        rows.push({
          text: byWord ? joinPieces(pieces) : pieces.map((piece) => piece.text).join(""),
          start,
          pieces: byWord ? pieces : null,
          end: byWord && !last.text.trim() ? last.start : NaN,
        });
      }
    }
    rows.sort((a, b) => a.start - b.start);
    rows.forEach((row, i) => {
      const before = rows[i - 1];
      if (before && !row.text.trim() && before.text.trim() && !(before.end > 0)) before.end = row.start;
    });
    return toDraft(rows, rows.some((row) => row.pieces));
  }

  // -> { lines, byWord, writers }, or { texts } if there are no times in it.
  function readFile(text) {
    if (/<tt[\s>]/.test(text)) {
      if (new DOMParser().parseFromString(text, "application/xml").getElementsByTagName("parsererror").length) {
        throw new Error("the file is damaged");
      }
      return fromTtml(text);
    }
    const timed = fromLrc(text);
    return timed.lines.length ? timed : { texts: cleanPaste(text) };
  }

  // The way Spicy Lyrics does it, as not every way works inside Spotify.
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/ttml+xml" }));
    const link = make("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---- File windows ----

  // The id makes every window start in the folder that was used last.
  const PICKER_ID = "lyrics-card";
  const FILE_TYPES = [{ description: "Lyrics", accept: { "application/ttml+xml": [".ttml"] } }];
  const FOLDER = "Spicy Lyrics files";

  const fileName = ({ artist, title }) =>
    [artist, title].filter(Boolean).join(" - ").replace(/[\\/:*?"<>|\u0000-\u001F]/g, "_").trim().replace(/\.+$/, "") || "lyrics";

  // File Explorer on Windows, Finder on a Mac. -> what was picked, null if it was cancelled,
  // or undefined if Spotify can't show one, which it says by "cancelling" right away.
  async function pick(kind, options = {}) {
    if (!window[kind]) return undefined;
    const asked = Date.now();
    try {
      return await window[kind]({ id: PICKER_ID, startIn: "downloads", ...options });
    } catch (error) {
      if (error?.name === "AbortError" && Date.now() - asked > 200) return null;
      console.warn(TAG, "Couldn't open a file window:", error);
      return undefined;
    }
  }

  async function writeFile(handle, text) {
    const file = await handle.createWritable();
    await file.write(text);
    await file.close();
  }

  // -> what to tell the user
  async function saveFile(name, text) {
    const handle = await pick("showSaveFilePicker", { suggestedName: `${name}.ttml`, types: FILE_TYPES });
    if (handle === null) return "Export cancelled. Nothing was saved.";
    if (handle) {
      try {
        await writeFile(handle, text);
        return `Exported "${handle.name}".`;
      } catch (error) {
        console.warn(TAG, "Couldn't write the file:", error);
      }
    }
    download(`${name}.ttml`, text);
    return `Exported "${name}.ttml" to your Downloads folder.`;
  }

  // ---- All saved lyrics ----

  // Exported files say which song they are for, so that they can all be put back at once.
  const SONG_MARK = /(<tt\b[^>]*?)\sdata-song="([^"]*)"/;
  const unstamp = (ttml) => ttml.replace(SONG_MARK, "$1");
  const stamp = (ttml, uri) =>
    unstamp(ttml).replace(/<tt(?=[\s>])/, () => `<tt data-song="${escapeXml(uri).replace(/"/g, "&quot;")}"`);
  function songOf(ttml) {
    const uri = (SONG_MARK.exec(ttml)?.[2] ?? "")
      .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    return /^spotify:(?:track:[A-Za-z0-9]{22}|local:.+)$/.test(uri) ? uri : null;
  }

  // Spicy Lyrics keeps lyrics by song uri only. -> Map of uri to song, as far as they're known.
  async function findSongs(uris) {
    const songs = new Map();
    const decode = (text) => { try { return decodeURIComponent(text.replace(/\+/g, " ")); } catch { return text; } };
    for (const uri of uris) {
      const [, artist, , title, secs] = /^spotify:local:([^:]*):([^:]*):([^:]*):(\d+)$/.exec(uri) ?? [];
      if (title) songs.set(uri, { uri, title: decode(title), artist: decode(artist), duration: Number(secs) * 1000 || Infinity });
    }
    const online = uris.filter((uri) => /^spotify:track:/.test(uri));
    const graph = window.Spicetify?.GraphQL;
    const request = graph?.Definitions?.decorateContextTracks ?? {
      name: "decorateContextTracks",
      operation: "query",
      sha256Hash: "383de00240775c39a6afe0b1055dc562b2a3930894201f9762f3fc32a74971c7",
      value: null,
    };
    for (let i = 0; graph?.Request && i < online.length; i += 50) {
      try {
        const { data } = await graph.Request(request, { uris: online.slice(i, i + 50) });
        for (const entry of data?.lookupEntities ?? data?.tracks ?? []) {
          const track = entry?.typedEntity?.data ?? entry?.data ?? entry;
          if (!track?.uri || !track.name) continue;
          songs.set(track.uri, {
            uri: track.uri,
            title: track.name,
            artist: track.artists?.items?.[0]?.profile?.name ?? "",
            duration: Number(track.duration?.totalMilliseconds) || Infinity,
          });
        }
      } catch (error) {
        console.warn(TAG, "Couldn't get the names of saved songs:", error);
      }
    }
    const playing = currentSong();
    if (playing && uris.includes(playing.uri)) songs.set(playing.uri, playing);
    return songs;
  }

  function goToSong(uri) {
    const id = /^spotify:track:(\w+)$/.exec(uri)?.[1];
    window.Spicetify.Platform.History.push(id ? `/track/${id}` : "/collection/local-files"); // local files have no pages
    closeEditor();
  }

  // only: the uri of the one song to get. -> songs, with their lyrics as ttml
  async function savedSongs(only = null) {
    let keys;
    const texts = await withStore("readonly", (store) => {
      keys = store.getAllKeys(only);
      return store.getAll(only);
    });
    const uris = keys.result;
    const songs = await findSongs(uris);
    return uris
      .map((uri, i) => ({ ttml: texts[i], ...(songs.get(uri) ?? { uri, title: `Unknown song (${uri.split(":").pop()})`, artist: "", duration: Infinity }) }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  // ---- The lyrics folder ----

  // Kept between restarts: "folder", and "written", the file of each song: { file, modified }.
  const kept = (mode, run) => withStore(mode, run, "lyrics-card-files", "kept");
  const keep = (key, value) => kept("readwrite", (store) => store.put(value, key));

  async function holdsOther(folder, name, uri) {
    try {
      const other = songOf(await (await (await folder.getFileHandle(name)).getFile()).text());
      return Boolean(other) && other !== uri;
    } catch {
      return false; // there is no such file
    }
  }

  // Writes every saved song, or only the one with that uri. careful: leaves files alone that were changed outside Spotify.
  async function writeFolder(folder, careful, only = null) {
    const all = await savedSongs(only);
    const written = (await kept("readonly", (store) => store.get("written"))) ?? {};
    const used = new Set(Object.values(written).map(({ file }) => file.toLowerCase()));
    let count = 0;
    let left = 0;
    try {
      for (const song of all) {
        const { ttml } = song;
        if (typeof ttml !== "string") continue;
        let file = written[song.uri]?.file; // the same one as last time
        if (!file) {
          const base = fileName(song);
          file = `${base}.ttml`;
          // Never one that holds another song, such as from before Spotify was reset.
          for (let n = 2; used.has(file.toLowerCase()) || await holdsOther(folder, file, song.uri); n++) file = `${base} (${n}).ttml`;
          used.add(file.toLowerCase());
        }
        const handle = await folder.getFileHandle(file, { create: true });
        const before = await handle.getFile();
        const old = before.size ? await before.text() : "";
        const text = stamp(ttml, song.uri);
        if (old !== text) {
          const changed = old && unstamp(old) !== unstamp(ttml) && written[song.uri]?.modified !== before.lastModified;
          if (careful && changed) { left++; continue; }
          await writeFile(handle, text);
        }
        written[song.uri] = { file, modified: (await handle.getFile()).lastModified };
        count++;
      }
    } finally {
      await keep("written", written);
    }
    return { count, left };
  }

  // After a song is saved, if there is a folder and Spotify may still write to it. Never asks.
  async function updateFolder(uri) {
    try {
      const folder = await kept("readonly", (store) => store.get("folder"));
      if (await folder?.queryPermission({ mode: "readwrite" }) === "granted") await writeFolder(folder, true, uri);
    } catch (error) {
      console.warn(TAG, "Couldn't update the lyrics folder:", error);
    }
  }

  const files = (count) => (count === 1 ? "1 file" : `${count} files`);

  // Asks where the folder should be, and fills it.
  async function chooseFolder(say, careful) {
    const last = await kept("readonly", (store) => store.get("folder")).catch(() => null);
    const picked = await pick("showDirectoryPicker", { mode: "readwrite", ...(last && { startIn: last }) });
    if (picked === null) return say("No folder was chosen. Nothing was exported.");
    try {
      if (!picked) {
        const all = await savedSongs();
        for (const song of all) {
          const { ttml } = song;
          if (typeof ttml === "string") download(`${fileName(song)}.ttml`, stamp(ttml, song.uri));
        }
        return say(`Exported ${files(all.length)} to your Downloads folder.`);
      }
      // A folder of its own, so nothing else in there is touched.
      const folder = picked.name === FOLDER ? picked : await picked.getDirectoryHandle(FOLDER, { create: true });
      if (!last || !(await last.isSameEntry(folder))) await keep("written", {});
      await keep("folder", folder);
      const { count, left } = await writeFolder(folder, careful);
      say(`Your lyrics are in the folder "${FOLDER}": ${files(count)}.${leftAlone(left)} Press Open folder to see them.`);
    } catch (error) {
      console.warn(TAG, "Couldn't fill the lyrics folder:", error);
      say(`Couldn't write to that folder: ${error?.message || error}`);
    }
  }
  const leftAlone = (left) =>
    (left ? ` ${files(left)} changed outside Spotify ${left === 1 ? "was" : "were"} left alone. Export all replaces ${left === 1 ? "it" : "them"}.` : "");

  // Brings the folder up to date, then shows it. The files can be copied from the window.
  // One that is picked opens in the editor, and several are imported. say: shows a message
  async function openFolder(say) {
    const none = "This version of Spotify can't open a file window. Your exported files are in your Downloads folder.";
    if (!window.showOpenFilePicker) return say(none);
    const folder = await kept("readonly", (store) => store.get("folder")).catch(() => null);
    if (!folder) return chooseFolder(say, true);
    try {
      let allowed = await folder.queryPermission({ mode: "readwrite" });
      if (allowed === "prompt") allowed = await folder.requestPermission({ mode: "readwrite" });
      if (allowed === "granted") {
        await folder.keys().next(); // fails if it is gone
        const { left } = await writeFolder(folder, true);
        if (left) say(leftAlone(left).trim());
      } else {
        say("Spotify wasn't allowed to update the files, so newer lyrics may be missing. Export all adds them.");
      }
    } catch (error) {
      if (error?.name === "NotFoundError") {
        await kept("readwrite", (store) => store.delete("folder"));
        return say("The lyrics folder was moved or deleted. Press Open folder again to choose a new place.");
      }
      console.warn(TAG, "Couldn't update the lyrics folder:", error);
      say("The files couldn't be updated, so newer lyrics may be missing. Export all adds them.");
    }
    // A window only opens shortly after a click.
    if (navigator.userActivation?.isActive === false) return say("The files are up to date. Press Open folder again to see them.");
    const picked = await pick("showOpenFilePicker", { startIn: folder, multiple: true, types: FILE_TYPES });
    if (picked === undefined) return say(none);
    if (!picked?.length) return;
    try {
      const chosen = await Promise.all(picked.map((handle) => handle.getFile()));
      if (chosen.length > 1) return await importFiles(chosen);
      const [file] = chosen;
      const uri = songOf(await file.text());
      const song = uri
        ? (await findSongs([uri])).get(uri) ?? { uri, title: file.name.replace(/\.ttml$/i, ""), artist: "", duration: Infinity }
        : (await savedSongs()).find((each) => `${fileName(each)}.ttml` === file.name) ?? currentSong();
      if (!song) return say("Play the song this file is for, then open it again.");
      window.Spicetify.PopupModal?.hide?.(); // the theme settings
      openEditor(song, file);
    } catch (error) {
      fail("Couldn't open that file", error);
    }
  }

  // Puts exported files back. Lyrics that are already here stay, unless replace is set.
  async function importFiles(list, replace = false) {
    const clash = [];
    const counts = { added: 0, same: 0, unknown: 0, broken: 0 };
    for (const file of list) {
      try {
        if (file.size > 5e6) throw new Error("too big");
        const text = await file.text();
        const uri = songOf(text);
        if (!uri) { counts.unknown++; continue; }
        if (!readFile(text).lines?.length) throw new Error("no lyrics");
        const ttml = unstamp(text);
        const old = await load(uri);
        if (typeof old === "string" && unstamp(old) === ttml) { counts.same++; continue; }
        if (old && !replace) { clash.push(file); continue; }
        await save(uri, ttml);
        counts.added++;
      } catch (error) {
        console.warn(TAG, `Couldn't import "${file.name}":`, error);
        counts.broken++;
      }
    }
    const songs = (count) => (count === 1 ? "1 song" : `${count} songs`);
    const { added, same, unknown, broken } = counts;
    const message = [
      !list.length ? "There are no .ttml files in that folder."
        : `Imported ${songs(added)}.${added ? " They show the next time each song plays." : ""}`,
      same && `${songs(same)} already had the same lyrics.`,
      unknown && `${files(unknown)} ${unknown === 1 ? "doesn't" : "don't"} say which song ${unknown === 1 ? "it's" : "they're"} for: play the song, then use Import in its editor.`,
      broken && `${files(broken)} couldn't be read.`,
      clash.length && `${songs(clash.length)} ${clash.length === 1 ? "has" : "have"} different lyrics here already, and ${clash.length === 1 ? "was" : "were"} left alone.`,
    ].filter(Boolean).join(" ");
    window.Spicetify.PopupModal?.hide?.();
    await openSaved(message, clash);
  }

  async function importAll(say) {
    const last = await kept("readonly", (store) => store.get("folder")).catch(() => null);
    const picked = await pick("showDirectoryPicker", { mode: "read", ...(last && { startIn: last }) });
    if (picked === undefined) return say("This version of Spotify can't open a folder. Use Import in a song's editor instead.");
    if (!picked) return;
    const read = async (folder) => {
      const found = [];
      for await (const entry of folder.values()) {
        if (entry.kind === "file" && /\.ttml$/i.test(entry.name)) found.push(await entry.getFile());
      }
      return found;
    };
    try {
      let found = await read(picked);
      if (!found.length) { // the folder it is in was picked
        const inside = await picked.getDirectoryHandle(FOLDER).catch(() => null);
        if (inside) found = await read(inside);
      }
      await importFiles(found);
    } catch (error) {
      say(`Couldn't read that folder: ${error?.message || error}`);
    }
  }

  function goToSong(uri) {
    const id = /^spotify:track:(\w+)$/.exec(uri)?.[1];
    window.Spicetify.Platform.History.push(id ? `/track/${id}` : "/collection/local-files"); // local files have no pages
    closeEditor();
  }

  // message: what just happened. clash: files that importFiles left out
  async function openSaved(message = "", clash = []) {
    let all;
    try {
      all = await savedSongs();
    } catch (error) {
      return fail("Couldn't open Spicy Lyrics' saved lyrics", error);
    }

    const content = make("div", "lyrics-card-editor");
    content.addEventListener("click", (event) => event.stopPropagation());
    content.addEventListener("mousedown", (event) => { if (event.target.closest("button")) event.preventDefault(); }); // so Space stays play and pause
    const hint = make("p", "lyrics-card-note lyrics-card-hint");
    hint.setAttribute("aria-live", "polite");
    const say = (text) => { hint.textContent = text; };
    say(message || (all.length
      ? `${all.length === 1 ? "1 song has" : `${all.length} songs have`} lyrics saved in Spotify. Click one to go to it. To back them up, press Open folder and copy the files. Import all puts them back.`
      : "No lyrics are saved yet. If you have a backup, press Import all and choose its folder."));
    if (clash.length) hint.append(" ", makeButton("Replace with the files", () => importFiles(clash, true), "lyrics-card-small"));

    const list = make("div", "lyrics-card-saved");
    for (const song of all) {
      const row = make("div", "lyrics-card-row");
      const names = make("button", "lyrics-card-text lyrics-card-link");
      names.type = "button";
      names.title = "Go to this song in Spotify";
      names.addEventListener("click", () => goToSong(song.uri));
      names.append(make("span", "lyrics-card-title", song.title), make("span", "lyrics-card-subtitle", song.artist));
      const exportOne = makeButton("Export", async () => {
        const { ttml } = song; // read already, as a file window only opens straight after a click
        say(typeof ttml === "string" ? await saveFile(fileName(song), stamp(ttml, song.uri)) : "Those lyrics can't be read.");
      }, "lyrics-card-small");
      const tools = make("div", "lyrics-card-tools");
      tools.append(makeButton("Edit", () => openEditor(song), "lyrics-card-small"), exportOne);
      row.append(names, tools);
      list.append(row);
    }

    const folderButton = makeButton("Open folder", () => openFolder(say), "lyrics-card-primary");
    folderButton.title = "Shows all your lyrics as files, to copy somewhere safe. Pick one to open it in the editor";
    const importButton = makeButton("Import all", () => importAll(say));
    importButton.title = "Puts back every lyrics file in a folder";
    const exportButton = makeButton("Export all", () => chooseFolder(say, false));
    exportButton.title = "Choose another place for the lyrics folder, or replace all the files in it";
    exportButton.disabled = !all.length;
    const buttons = make("div", "lyrics-card-buttons");
    const left = make("div", "lyrics-card-files");
    left.append(importButton, exportButton);
    buttons.append(left, folderButton);
    content.append(hint, list, buttons);
    openPanel("Saved lyrics", content);
  }

  // ---- The song's position ----

  const JUMP_MS = 3000; // stop waiting for Spotify to confirm a jump after this long
  const COMMAND_MS = 1500;

  const POLL_MS = 40;
  const SLOW_POLL_MS = 250; // once the clock is known to run evenly, or while paused
  const STALLED_MS = 500;

  // Spotify has two clocks. Its player state is an estimate that can be well off the
  // sound, above all after a jump. getPositionState follows the sound, and is what Spicy
  // Lyrics plays lyrics by, so times have to come from it too. Like Spicy Lyrics, this
  // uses the state when music plays on another device, or while the good clock is stuck,
  // as it is in some versions of Spotify.
  //
  // Spotify also jumps and plays separately, each with a delay, and until it's done it
  // reports the old position. So commands go one at a time, and after a jump nothing is
  // believed until Spotify reports being there.
  function makePlayhead() {
    const player = window.Spicetify.Player;
    let to = null; // still to be done
    let playing = null;
    let busy = false;
    let jump = null; // { to, at } not confirmed yet

    let sample = null; // { position, at, uri }: a new position, and when it was that
    let fresh = 0; // new positions in a row
    let stuck = false;
    let stopped = false;

    // Asking Spotify is the costly part. Between answers the position is worked out, which
    // is just as exact when the clock runs evenly, so then it's asked less often.
    let even = 0; // answers in a row that were where they should be
    let asked = 0;
    let wasPlaying = null;
    let wasUri = null;
    function due() {
      const playing = player.isPlaying();
      const uri = player.data?.item?.uri;
      const changed = playing !== wasPlaying || uri !== wasUri;
      wasPlaying = playing;
      wasUri = uri;
      if (changed || jump) even = 0;
      const settled = !changed && !jump && (stuck || !playing || even >= 10); // stuck: only to see if it runs again
      return Date.now() - asked >= (settled ? SLOW_POLL_MS : 0);
    }

    const soundClock = () => {
      const context = window.Spicetify.Platform?.PlayerAPI?._contextPlayer;
      return context?.getPositionState && window.Spicetify.Platform.PlaybackAPI?._isLocal !== false ? context : null;
    };

    async function listen() {
      while (!stopped) {
        if (!due()) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          continue;
        }
        try {
          asked = Date.now();
          const uri = player.data?.item?.uri;
          const position = Number((await soundClock()?.getPositionState({}))?.position);
          const answered = Date.now();
          const at = asked + (answered - asked) / 2;
          if (Number.isFinite(position) && uri === player.data?.item?.uri) {
            // A clock that doesn't tick keeps the time it was first seen at.
            if (!player.isPlaying() || sample?.uri !== uri || (jump && sample.at < jump.at)) {
              sample = { position, at, uri };
              fresh = 0;
            } else if (sample.position !== position) {
              fresh = at - sample.at > STALLED_MS ? 1 : fresh + 1;
              even = Math.abs(position - sample.position - (at - sample.at)) < 15 ? even + 1 : 0;
              sample = { position, at, uri };
              if (fresh >= 3) stuck = false;
            } else {
              even = 0;
              if (at - sample.at > STALLED_MS) stuck = true;
            }
          }
        } catch (error) {
          console.warn(TAG, "Couldn't ask Spotify for the position:", error);
          sample = null;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    }
    listen();

    function reported() {
      if (sample && !(stuck && player.isPlaying()) && soundClock() && sample.uri === player.data?.item?.uri) {
        if (jump && sample.at < jump.at) return NaN; // from before the jump
        return sample.position + (player.isPlaying() ? Date.now() - sample.at : 0);
      }
      const state = player.origin?._state;
      if (!Number.isFinite(state?.positionAsOfTimestamp)) return player.getProgress();
      const moving = !state.isPaused && !state.isBuffering;
      return state.positionAsOfTimestamp + (moving ? (Date.now() - state.timestamp) * (state.speed || 1) : 0);
    }

    async function send() {
      if (busy) return;
      busy = true;
      while (to !== null || playing !== null) {
        let command;
        try {
          if (to !== null) {
            const ms = to;
            to = null;
            command = player.origin?.seekTo ? player.origin.seekTo(ms) : player.seek(ms);
          } else {
            const resume = playing;
            playing = null;
            const name = resume ? "resume" : "pause";
            command = player.origin?.[name] ? player.origin[name]() : resume ? player.play() : player.pause();
          }
          await Promise.race([command, new Promise((resolve) => setTimeout(resolve, COMMAND_MS))]);
        } catch (error) {
          console.warn(TAG, "Spotify didn't follow:", error);
        }
      }
      busy = false;
    }

    const playhead = {
      jumping() {
        if (!jump) return false;
        const passed = Date.now() - jump.at;
        const at = reported();
        if (passed > JUMP_MS || (at >= jump.to - 300 && at <= jump.to + passed + 300)) jump = null;
        return Boolean(jump);
      },
      position: () => (playhead.jumping() ? jump.to : reported()),
      isPlaying: () => playing ?? player.isPlaying(),
      seek(ms) { to = ms; jump = { to: ms, at: Date.now() }; send(); },
      play() { playing = true; send(); },
      pause() { playing = false; send(); },
      stop() { stopped = true; },
    };
    return playhead;
  }

  // ---- The timing screen ----
  //
  // Has its own small player. Clicking a line gives it the time the song is at. No
  // keys are used, so Space plays and pauses as it does everywhere in Spotify.

  const AHEAD_MS = 100; // Spicy Lyrics shows lyrics this much early, so the preview does too
  const RUN_UP_MS = 3000; // how far before a line to start playing it
  const SKIP_MS = 5000;
  const SHIFT_MS = 100;

  const WORDS_KEY = "lyrics-card:word-timing"; // remembers the switch for the next song


  const HELD_MS = 400; // a press longer than this is a drawn-out word, not a click
  const LONGEST_LINE_MS = 20000; // an End click later than this was meant for another line
  const NEARBY_MS = 4000; // a click further than this from a line's time was meant for another line

  const clock = (ms) => {
    const tenths = Math.round(ms / 100);
    return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
  };
  const parseClock = (text) =>
    /^\s*(?:\d+:)?\d+(?:\.\d+)?\s*$/.test(text)
      ? Math.round(text.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000)
      : null;

  // Puts word k of a line at a new time. The words around it only move if they have to,
  // or if their times were estimates anyway.
  function moveWord(words, k, at, end, estimated) {
    const old = words[k];
    const scale = (time, from, to, newFrom, newTo) =>
      Math.round(to > from ? newFrom + ((time - from) / (to - from)) * (newTo - newFrom) : newFrom);
    const until = Math.max(end, at + (words.length - k) * 100);
    const moved = words.map((time, j) => {
      if (j === k) return at;
      if (j < k) return estimated || time >= at ? scale(time, words[0], old, words[0], at) : time;
      return estimated || words[k + 1] <= at ? scale(time, old, Math.max(end, old + 1), at, until) : time;
    });
    for (let j = 1; j < moved.length; j++) moved[j] = Math.max(moved[j], moved[j - 1] + 20);
    return moved;
  }

  // Two tabs. Edit has the text to paste into, and the lines to split and mark. Record sets
  // the times. actions: what openEditor does with the result. Returns what puts the cursor
  // in the text, for once the panel is open.
  function timeLines(song, from, content, actions) {
    const playhead = makePlayhead();
    let { lines } = from;
    // The switch: whether clicks in Record time words, or else whole lines.
    const marked = (line) => Boolean(line.voice) || line.text.includes("|");
    let wordMode = localStorage.getItem(WORDS_KEY) === "on";
    if (from.byWord === false || lines.some((line) => line.words)) wordMode = from.byWord;
    else if (from.byWord && !lines.some(marked)) wordMode = true;
    // Whether the lyrics light up word by word. Anything only that can show turns it on.
    const litByWord = () => wordMode || lines.some((line) => line.words || marked(line));
    let byWord = litByWord(); // kept up to date by render
    const todo = (line) => Boolean(line) && (line.start === null || (wordMode && !line.words));
    let writers = from.writers ?? null;
    let tapping = null; // while words are being clicked: { i, times, held }, or { i, only: k, held } for one word
    let tapped = null; // { i, at } the line that was just finished that way
    let target = lines.findIndex(todo); // the line to click next, -1 once all are timed

    let editing = true; // or else recording: clicks set times
    let recorded = false; // whether Record was opened yet
    let isDraft = actions.isDraft;
    let armed = -1; // the line whose ▶ was pressed: the next click on it may move it anywhere
    const history = [];

    const isPlayingThis = () => currentSong()?.uri === song.uri;
    const missing = () => untimed(lines);
    const position = () => (isPlayingThis() ? playhead.position() : 0);
    const shownAt = () => position() + (playhead.isPlaying() ? AHEAD_MS : 0);

    function seek(ms) {
      if (!isPlayingThis()) return say("Play this song first.");
      const end = Number.isFinite(song.duration) ? song.duration - 500 : Infinity;
      playhead.seek(Math.round(Math.max(0, Math.min(ms, end))));
    }
    function playFrom(ms) {
      seek(ms);
      if (isPlayingThis()) playhead.play();
    }

    // ---- Layout ----

    const hint = make("p", "lyrics-card-note lyrics-card-hint");
    hint.setAttribute("aria-live", "polite");
    const say = (message, label, run) => {
      hint.textContent = message;
      if (label) hint.append(" ", makeButton(label, run, "lyrics-card-small"));
    };

    const playButton = makeButton("Play", () => {
      if (!isPlayingThis()) return say("Play this song first.");
      if (playhead.isPlaying()) playhead.pause();
      else playhead.play();
    }, "lyrics-card-primary lyrics-card-play");
    const slider = make("input", "lyrics-card-slider");
    slider.type = "range";
    slider.min = 0;
    slider.max = Number.isFinite(song.duration) ? song.duration : 0;
    slider.step = 100;
    slider.value = 0;
    slider.setAttribute("aria-label", "Position in the song");
    let dragging = false;
    const drop = () => {
      if (!dragging) return;
      dragging = false;
      seek(Number(slider.value));
      slider.blur();
    };
    slider.addEventListener("input", () => { dragging = true; now.textContent = clock(Number(slider.value)); });
    slider.addEventListener("change", drop);
    slider.addEventListener("pointerup", () => setTimeout(drop)); // dragged back to where it was: no "change"
    const now = make("span", "lyrics-card-now", clock(0));
    const bar = make("div", "lyrics-card-player");
    bar.append(
      playButton,
      makeButton("-5 s", () => seek(position() - SKIP_MS)),
      makeButton("+5 s", () => seek(position() + SKIP_MS)),
      slider, now);

    const list = make("div", "lyrics-card-lines");
    let rows = [];

    function makeRow(line, i) {
      const row = make("div", "lyrics-card-line");
      const play = make("button", "lyrics-card-from", "▶");
      play.type = "button";
      play.title = "Play from just before this line";
      play.setAttribute("aria-label", `Play from just before: ${plain(line.text)}`);
      play.addEventListener("click", () => {
        const start = lines[i].start ?? lines.findLast((other, j) => j < i && other.start !== null)?.start ?? 0;
        if (tapping && tapping.i !== i) keepTapped(); // on the same line, it starts over
        tapping = null;
        if (!editing) {
          armed = i;
          if (lines.some(todo)) target = i;
        }

        playFrom(start - RUN_UP_MS);
        render();
      });
      const time = make("input", "lyrics-card-time");
      time.placeholder = "-:--";
      time.setAttribute("aria-label", `Start time of: ${plain(line.text)}`);
      time.addEventListener("keydown", (event) => {
        if (event.key === "Escape") return;
        event.stopPropagation(); // typing isn't a Spotify shortcut
        if (event.key === "Enter") time.blur();
      });
      time.addEventListener("change", () => {
        const typed = parseClock(time.value);
        if (typed !== null) setStart(i, typed);
        else if (!time.value.trim()) change(() => setLine(i, { start: null, words: null, end: null }), i);
        else say("Type a time like 1:02.5");
        time.value = lines[i].start === null ? "" : clock(lines[i].start); // render skips the focused box
      });
      const endTime = make("input", "lyrics-card-time lyrics-card-end");
      endTime.setAttribute("aria-label", `End time of: ${plain(line.text)}`);
      endTime.addEventListener("keydown", (event) => {
        if (event.key === "Escape") return;
        event.stopPropagation();
        if (event.key === "Enter") endTime.blur();
      });
      endTime.addEventListener("change", () => {
        const typed = parseClock(endTime.value);
        if (typed !== null) setEnd(i, typed);
        else if (!endTime.value.trim()) change(() => setLine(i, { end: null }), i, true);
        else say("Type a time like 1:02.5");
        endTime.value = lines[i].end === null ? "" : clock(lines[i].end);
      });
      time.title = "When this line starts";
      const text = make("button", "lyrics-card-words");
      text.type = "button";

      const parts = splitWords(line.text).map((word) => {
        const part = make("span", "", word.text);
        text.append(part, word.split ? make("i", "lyrics-card-dot", "·") : word.glued ? "" : " ");
        return part;
      });
      // On press, not on release, which would be late. Keyboard clicks have no press.
      text.addEventListener("pointerdown", (event) => { if (!editing && event.button === 0) stamp(i, true); });
      text.addEventListener("click", (event) => {
        if (!editing) { if (event.detail === 0) stamp(i); return; }
        const k = parts.indexOf(event.target);
        if (k >= 0) openWord(i, k);
        else editLine(i, lines[i].text);
      });
      text.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const k = parts.indexOf(event.target);
        if (k >= 0) (editing ? openWord : redoWord)(i, k);
      });

      const endButton = makeButton("End", (event) => { if (event.detail === 0) stampEnd(i); }, "lyrics-card-small");
      endButton.addEventListener("pointerdown", (event) => { if (event.button === 0) stampEnd(i); });
      endButton.title = "Click when the last word of this line stops";
      const second = makeButton("Voice 2", () => setVoice(i, SECOND), "lyrics-card-small");
      second.title = "Another singer: shown on the other side, and can overlap other lines";
      const splitButton = makeButton("Split", () => editLine(i, lines[i].text.includes("|") ? lines[i].text : guessSplits(lines[i].text)), "lyrics-card-small");
      splitButton.title = "Split all of this line's words into syllables";
      const adlib = makeButton("Background", () => setVoice(i, ADLIB), "lyrics-card-small");
      adlib.title = i
        ? "Ad-lib or background vocal: shown small under the line above, and can play at the same time"
        : "The first line can't be a background line";
      adlib.disabled = !i;
      const add = makeButton("+", () => addLine(i), "lyrics-card-small lyrics-card-round");
      add.title = "Add a line below";
      add.setAttribute("aria-label", add.title);
      const clear = makeButton("✕", () => clearLine(i), "lyrics-card-small lyrics-card-round");
      const tools = make("div", "lyrics-card-tools");
      for (const button of [endButton, clear]) button.classList.add("lyrics-card-to-record");
      for (const button of [splitButton, second, adlib, add]) button.classList.add("lyrics-card-to-edit");
      tools.append(endButton, splitButton, second, adlib, add, clear);

      row.append(play, time, endTime, text, tools);
      return { row, text, time, endTime, parts, endButton, second, adlib, clear };

    }

    function buildRows() {
      const { scrollTop } = list;
      rows = lines.map(makeRow);
      list.replaceChildren(...rows.map(({ row }) => row));
      list.scrollTop = scrollTop;
    }

    // ---- The text ----

    const textOf = (from) => from.map((line) => plain(line.text)).join("\n");
    const PASTE_HERE = "Paste the lyrics here. Open Genius looks the song up in your browser.";
    const box = make("textarea");
    box.placeholder = actions.lookUp ? "Looking for this song's lyrics..." : PASTE_HERE;
    box.setAttribute("aria-label", "Lyrics");
    box.spellcheck = false;

    // Lines keep their times and marks by comparing the text with the lines as they were
    // before any typing, so clearing it to paste it again loses nothing. All the typing in
    // between two other changes is one Undo step.
    let base = lines;
    let typing = null;
    let reading = false;
    let undoable = false;
    function readBox() {
      if (typing === null) return;
      clearTimeout(typing);
      typing = null;
      const next = keepTiming(base, cleanPaste(box.value));
      if (sameTexts(next, lines)) return;
      reading = true;
      change(() => { lines = next; });
      reading = false;
      if (undoable) history.pop();
      undoable = true;
      render();
    }
    box.addEventListener("input", () => {
      clearTimeout(typing);
      typing = setTimeout(readBox, 250);
    });
    box.addEventListener("blur", () => {
      readBox();
      put(box, "value", textOf(lines)); // without headings like [Chorus]
    });
    // Keeps Spotify's shortcuts (Space, Ctrl+A...) away while typing. Escape still closes.
    box.addEventListener("keydown", (event) => { if (event.key !== "Escape") event.stopPropagation(); });

    // ---- Songwriters ----

    const writersBox = make("input", "lyrics-card-writers");
    writersBox.setAttribute("aria-label", "Songwriters");
    writersBox.placeholder = "Real names, with commas between them";
    writersBox.spellcheck = false;
    const writersText = () => (writers ?? []).join(", ");
    function readWriters() {
      const typed = cleanWriters([writersBox.value]);
      if (typed.join("\n") !== (writers ?? []).join("\n")) change(() => { writers = typed; });
    }
    writersBox.addEventListener("change", () => {
      readWriters();
      put(writersBox, "value", writersText());
    });
    writersBox.addEventListener("keydown", (event) => {
      if (event.key === "Escape") return;
      event.stopPropagation(); // typing isn't a Spotify shortcut
      if (event.key === "Enter") writersBox.blur();
    });
    const writersRow = make("label", "lyrics-card-writers-row", "Songwriters");
    writersRow.append(writersBox);

    // Fills them in, unless there are some already or someone is typing them. The names from
    // Spicy Lyrics (better) replace Spotify's, which can be stage names.
    let filled = null;
    function foundWriters(names, better = false) {
      if (!names?.length || !list.isConnected || writersBox.value !== writersText()) return;
      if (writers && !(better && writers === filled)) return;
      for (const step of history) {
        if (!step.writers || step.writers === filled) step.writers = names; // not a change to undo
      }
      filled = writers = names;
      if (isDraft) keepDraft();
      put(writersBox, "value", writersText());
    }
    async function lookUpWriters() {
      if (writers) return;
      try {
        foundWriters(await actions.findWriters());
      } catch (error) {
        console.warn(TAG, "Couldn't get the songwriters from Spotify:", error);
      }
    }

    // ---- Files ----

    const importButton = makeButton("Import", () => {
      const input = make("input");
      input.type = "file";
      input.accept = ".ttml,.xml,.lrc,.txt";
      input.addEventListener("change", () => { if (input.files[0]) importFile(input.files[0]); });
      input.click();
    });
    importButton.title = "Open a lyrics file: .ttml, .lrc or .txt";
    async function importFile(file) {
      let found;
      try {
        if (file.size > 5e6) throw new Error("it's too big to be lyrics");
        found = readFile(await file.text());
      } catch (error) {
        return say(`Couldn't open "${file.name}": ${error?.message || error}. Nothing was changed.`);
      }
      const { texts } = found;
      if (!(texts ?? found.lines).length) return say(`There are no lyrics in "${file.name}". Nothing was changed.`);
      if (!list.isConnected) return;
      readBox();
      readWriters();
      change(() => {
        lines = texts ? keepTiming(lines, texts) : found.lines;
        if (found.writers) writers = found.writers;
        if (!texts && missing() < lines.length) setWordMode(found.byWord);
      });

      say(`Opened "${file.name}"${texts ? ", which has no times in it" : ""}. Press Save to keep it, or Undo to go back.`);
    }

    const exportButton = makeButton("Export", () => {
      readBox();
      readWriters();
      const more = writers?.length ? "" : " It has no songwriters. You can add them in Edit.";
      saveFile(fileName(song), stamp(toTtml({ lines, byWord, writers }, song.duration), song.uri))
        .then((message) => say(message + (message.startsWith("Exported") ? more : "")));
    });
    exportButton.title = "Save these lyrics, with their times, marks and songwriters, as a .ttml file";

    // ---- Buttons ----

    const removeButton = makeButton("Remove", () =>
      say("This removes the lyrics you saved for this song.", "Remove them", actions.remove));
    removeButton.hidden = !actions.remove;
    const discardButton = makeButton("Discard changes", () =>
      say("This throws away everything since your last save.", "Discard it", () => {
        clearTimeout(typing);
        typing = null;
        tapping = null;
        actions.discard();
      }));

    const undoButton = makeButton("Undo", () => { readBox(); readWriters(); undo(); });
    const clearButton = makeButton("Clear times", () => {
      change(() => { lines = lines.map((line) => ({ ...line, ...(wordMode ? { words: null } : { start: null, words: null, end: null }) })); });

      seek(0);
    });
    const saveButton = makeButton("Save", () => {
      readBox();
      if (tapping) keepTapped();
      readWriters();
      if (lines.length) actions.save({ lines, byWord, writers });
    }, "lyrics-card-primary");
    const earlier = makeButton("All 0.1 s earlier", () => shift(-SHIFT_MS));
    const later = makeButton("All 0.1 s later", () => shift(SHIFT_MS));
    const buttons = make("div", "lyrics-card-buttons");
    const bracketsButton = makeButton("Mark (brackets) as background", markBrackets, "lyrics-card-small");
    bracketsButton.title = "Makes every part in brackets, like (ooh yeah), a background line";
    const left = make("div", "lyrics-card-files");
    left.append(importButton, exportButton, removeButton);
    buttons.append(left, earlier, later, clearButton, discardButton, undoButton, saveButton);

    const paste = make("div", "lyrics-card-paste");
    const pasteTop = make("div", "lyrics-card-top");
    pasteTop.append(
      make("p", "lyrics-card-note lyrics-card-song", "Lyrics"),
      bracketsButton,
      makeButton("Open Genius", () => openGenius(song), "lyrics-card-small"));
    paste.append(pasteTop, box, writersRow);

    const wordSwitch = make("label", "lyrics-card-switch", "Word by word");
    const wordBox = make("input");
    wordBox.type = "checkbox";
    wordBox.setAttribute("role", "switch");
    wordBox.checked = wordMode;
    wordSwitch.title = "On: click each word as it's sung. Off: click each line. Words you timed are kept either way";
    function setWordMode(on) {
      wordMode = wordBox.checked = on;
      localStorage.setItem(WORDS_KEY, on ? "on" : "off");
    }
    wordBox.addEventListener("change", () => {
      wordBox.blur();
      readBox();
      if (tapping) keepTapped();
      tapping = null;
      armed = -1;
      setWordMode(wordBox.checked);
      target = lines.findIndex(todo);
      if (isDraft) keepDraft();
      if (wordMode && editing) setMode(false); // straight to clicking words
      else guide();
      render();
    });

    wordSwitch.append(wordBox);

    const modes = make("div", "lyrics-card-modes");
    modes.setAttribute("role", "group");
    modes.setAttribute("aria-label", "What clicking does");
    const recordButton = makeButton("Record", () => setMode(false), "lyrics-card-small");
    recordButton.title = "Clicking a line or word sets its time";
    const editButton = makeButton("Edit", () => setMode(true), "lyrics-card-small");
    editButton.title = "Paste the lyrics, and split, mark or change lines and words. Times are left alone";
    modes.append(editButton, recordButton);
    function setMode(edit) {
      if (editing === edit) return;
      readBox();
      if (!lines.length) return say("Paste the lyrics first. Then you can time them in Record.");
      if (tapping) stopTapping(); // keeps the words clicked so far
      closeBoxes();
      editing = edit;
      armed = -1;
      // With lines left to time, wait at the right spot until Play is pressed. Otherwise the
      // song just goes on.
      if (!edit && !recorded && isPlayingThis() && lines.some(todo)) {
        playhead.pause();
        const near = lines[target]?.start ?? lines.findLast((line, i) => i < target && line.start !== null)?.start;
        seek(near === undefined ? 0 : near - RUN_UP_MS);
      }

      if (!edit) recorded = true;
      guide();
      render();
    }

    const top = make("div", "lyrics-card-top");
    top.append(make("p", "lyrics-card-song", song.artist ? `${song.title} by ${song.artist}` : song.title), modes, wordSwitch);
    content.replaceChildren(top, hint, bar, paste, list, buttons);
    // A clicked button would keep focus, and then Space would press it again.
    content.addEventListener("mousedown", (event) => {
      if (!/^(?:INPUT|TEXTAREA)$/.test(event.target.tagName) && event.target !== list) {
        event.preventDefault();
        if (content.contains(document.activeElement)) document.activeElement.blur();
      }
    });

    // Lines being sung are lit from their start to their end, several at once if they
    // overlap, which shows whether their times are right. The next line to time only has a
    // border, so that it's easy to click and can't be mistaken for one being sung.
    // Underlined: the word to click next or being held, or the word being sung.
    //
    // Nothing is touched between two moments where a line or word starts or ends. The list
    // is never scrolled for the user.
    let plan = []; // when everything plays, set by render
    let drawn = { from: Infinity, until: -Infinity, target: -1 }; // how long the drawing holds
    function draw(at, force = false) {
      if (!force && at >= drawn.from && at < drawn.until && target === drawn.target) return;
      drawn = { from: -Infinity, until: Infinity, target };
      const mark = (time) => {
        if (time <= at) drawn.from = Math.max(drawn.from, time);
        else drawn.until = Math.min(drawn.until, time);
      };
      const waiting = !editing && !tapping && todo(lines[target]) ? target : -1;

      rows.forEach((entry, i) => {
        const { row, parts } = entry;
        const part = plan[i];
        const here = tapping?.i === i;
        let sung = false;
        if (!tapping && lines[i].start !== null) {
          const end = byWord ? part.end : part.lineEnd;
          mark(part.start);
          mark(end);
          sung = part.start <= at && at < end;
        }
        row.classList.toggle("lyrics-card-next", here || sung);
        row.classList.toggle("lyrics-card-waiting", i === waiting);
        const singing = here || (sung && byWord);
        if (!singing && !entry.singing) return;
        entry.singing = singing;
        row.classList.toggle("lyrics-card-singing", singing);
        if (sung && byWord) part.words.forEach((word) => { mark(word.start); mark(word.end); });
        const next = here ? tapping.only ?? (tapping.held ? parts.length - 1 : tapping.times.length) : -1;
        parts.forEach((element, j) => {
          const word = part?.words[j];
          const current = here ? j === next : sung && word.start <= at && at < word.end;
          const past = here ? j < next : sung && word.start <= at;
          const name = !singing ? "" : current ? "lyrics-card-now-word" : past ? "lyrics-card-sung" : "";
          if (element.className !== name) element.className = name;
        });
      });
    }

    // Writing even the same text again makes the browser lay it out again.
    const put = (element, name, value) => { if (element[name] !== value) element[name] = value; };

    function render() {
      const left = missing();
      plan = layOut(lines, song.duration) ?? []; // nothing is timed yet
      if (!lines.length) editing = true;
      paste.hidden = !editing;
      list.hidden = !lines.length;
      if (box !== document.activeElement) put(box, "value", textOf(lines));
      if (writersBox !== document.activeElement) put(writersBox, "value", writersText());
      list.classList.toggle("lyrics-card-editing", editing);
      for (const [button, on] of [[recordButton, !editing], [editButton, editing]]) {
        button.classList.toggle("lyrics-card-chosen", on);
        put(button, "ariaPressed", String(on));
      }
      byWord = litByWord();
      rows.forEach(({ row, text, time, endTime, endButton, second, adlib, clear }, i) => {
        const line = lines[i];
        const timed = line.start !== null;
        const here = tapping?.i === i;
        put(text, "title", editing
          ? "Click a word to split it or make it background. Click beside the words to change the text"
          : wordMode ? "Click once for each word, as it's sung. Right-click a word to redo just that one"
          : "Click when this line starts. Right-click a word or syllable to redo its timing");
        clear.disabled = wordMode ? !line.words && !here : !timed;
        put(clear, "title", wordMode ? "Clear this line's word times. The line keeps its own time" : "Clear this line's timing");
        put(clear, "ariaLabel", clear.title);

        endButton.hidden = !timed || here;
        endTime.disabled = !timed;
        // An estimated end shows dimmed, as the placeholder.
        put(endTime, "placeholder", timed ? clock(byWord ? plan[i].end : plan[i].lineEnd) : "-:--");
        put(endTime, "title", line.end === null
          ? "When this line ends (estimated). Type a time, or click End when it stops"
          : "When this line ends. Empty it to go back to the estimate");
        if (endTime !== document.activeElement) put(endTime, "value", line.end === null ? "" : clock(line.end));
        put(endButton, "textContent", line.end === null ? "End" : "End ✓");
        second.classList.toggle("lyrics-card-chosen", line.voice === SECOND);
        put(second, "ariaPressed", String(line.voice === SECOND));
        adlib.classList.toggle("lyrics-card-chosen", line.voice === ADLIB);
        put(adlib, "ariaPressed", String(line.voice === ADLIB));
        row.classList.toggle("lyrics-card-second", line.voice === SECOND);
        row.classList.toggle("lyrics-card-adlib", line.voice === ADLIB);
        if (time !== document.activeElement) put(time, "value", timed ? clock(line.start) : "");
      });
      saveButton.textContent = left && left < lines.length ? `Save so far (${left} left)` : "Save";
      earlier.hidden = later.hidden = editing || left > 0;
      clearButton.hidden = editing;
      put(clearButton, "textContent", wordMode ? "Clear words" : "Clear times");
      clearButton.disabled = !lines.some((line) => (wordMode ? line.words : line.start !== null));

      bracketsButton.hidden = !editing || !lines.some((line, i) => unmarked(line, i));
      undoButton.disabled = !history.length && !tapping;
      saveButton.disabled = exportButton.disabled = !lines.length;
      discardButton.hidden = !isDraft;
      draw(shownAt(), true);
    }

    const guide = () => say(
      editing
        ? !lines.length
          ? "Paste the lyrics below. Then you can mark the lines, and time them in Record."
          : "Paste or change the lyrics in the box. Below it, click a word to split it or make it background, or click beside the words to change one line."
        : wordMode && lines.some(todo)
        ? "Press Play, then click the line with the border once for each word, as it's sung. Hold the last word until it stops. Then go on with the next line."
        : missing()
        ? "Press Play, then click each line the moment it starts. The next line has a border around it."
        : byWord
          ? "Everything is timed. Play the song to check. If a word is off, right-click it. If a last word is cut short, click End when it stops."
          : "Every line is timed. Play the song to check it, then press Save. To fix a line, press its ▶, click the line when it starts, and click End when it stops.");

    // ---- Changing lines ----

    // Leaving halfway through a line's words keeps the ones clicked so far.
    content.addEventListener("leave", () => {
      if (list.isConnected) {
        readBox();
        keepTapped();
        readWriters();
      }
    });
    function keepTapped() {
      const { i, times } = tapping ?? {};
      if (!times?.length || tapping.held) return false;
      const changes = history.length;
      const { words } = lines[i];
      if (times.length === 1 && !words) { // only where the line starts
        setStart(i, times[0]);
        return history.length !== changes;
      }
      // The line may have no time yet, or one that is a bit off.
      const part = layOut(words ? lines : lines.map((line, j) => (j === i ? { ...line, start: times[0] } : line)), song.duration)[i];
      const old = part.words.map((word) => word.start);
      const last = times.length - 1;
      const moved = moveWord(old, last, times[last], part.end, !words);
      times.forEach((time, j) => { moved[j] = time; });

      setStart(i, times[0], moved, lines[i].end > moved[moved.length - 1] ? lines[i].end : null);
      return history.length !== changes;
    }

    const keepDraft = () => {
      isDraft = lines.length > 0;
      if (isDraft) drafts.set(song.uri, { lines, byWord: wordMode, writers });

      else drafts.delete(song.uri);
    };
    const setLine = (i, patch) => { lines = lines.map((line, j) => (j === i ? { ...line, ...patch } : line)); };

    const sameTexts = (a, b) => a.length === b.length && a.every((line, i) => line.text === b[i].text);

    // after: the line that was just dealt with, so the one to click next comes after it.
    // stay: it was only adjusted, so don't run ahead to the next line without a time.
    function change(edit, after = -1, stay = false) {
      history.push({ lines, writers });
      closeBoxes();
      const before = lines;
      const current = target;
      tapping = null;
      armed = -1;
      edit();
      lines = settle(lines);
      if (!reading) {
        undoable = false;
        if (lines.length) base = lines;
      }
      keepDraft();
      const next = (from) => lines.findIndex((line, j) => j > from && todo(line));
      target = next(after) >= 0 ? next(after) : next(-1);
      if (stay && target >= 0) target = todo(lines[current]) ? current : after;

      if (!sameTexts(lines, before)) buildRows();
      guide();
      render();
    }

    function setStart(i, ms, newWords = null, newEnd = null) {
      const line = lines[i];
      const others = lines.map((other, j) => ({ ...other, j }))
        .filter((other) => other.j !== i && other.start !== null && other.voice !== ADLIB);
      const apply = () => {
        if (newWords || line.start === null) return setLine(i, { start: ms, words: newWords, end: newEnd });
        // Words move along with the start. The end is a time of its own and stays, if it still can.
        const by = ms - line.start;
        const words = line.words?.map((word) => word + by) ?? null;
        const fits = line.end >= (words ? words[words.length - 1] : ms) + 100;
        setLine(i, { start: ms, words, end: line.end === null || fits ? line.end : line.end + by });
      };

      if (line.voice === ADLIB) {
        const lead = others.findLast((other) => other.j < i);
        if (lead && Math.abs(ms - lead.start) > LONGEST_LINE_MS) {
          say(`A background line plays with the line above it, which starts at ${clock(lead.start)}.`);
          return render();
        }
      } else {
        // One voice sings its lines in order. Two voices can start together, or either first.
        const inOrder = (first, second, a, b) =>
          (a.voice === b.voice ? first < second : first <= second + LONGEST_LINE_MS);
        const above = others.findLast((other) => other.j < i);
        if (above && !inOrder(above.start, ms, above, line)) {
          say(`That's not after the line above, which starts at ${clock(above.start)}. Nothing was changed.`);
          return render();
        }
        const inTheWay = others.filter((other) => other.j > i && !inOrder(ms, other.start, line, other)).map((other) => other.j);
        if (inTheWay.length) {
          tapping = null;
          say(
            `That's after the line below, which starts at ${clock(lines[inTheWay[0]].start)}. Nothing was changed.`,
            inTheWay.length === 1 ? "Use it, and clear that line's time" : `Use it, and clear those ${inTheWay.length} lines' times`,
            () => change(() => {
              apply();
              for (const j of inTheWay) setLine(j, { start: null, words: null, end: null });
            }, i));
          return render();
        }
      }
      change(apply, i, line.start !== null);
    }

    // Whether a click can be trusted with a time.
    function canStamp() {
      if (!isPlayingThis()) { say("Play this song first."); return false; }
      if (playhead.jumping()) { say("Spotify is still jumping there. Try again in a moment."); return false; }
      return true;
    }

    function stamp(i, mouse = false) {
      if (!canStamp()) return;
      const at = Math.round(position());
      if (tapping?.only !== undefined) {
        if (tapping.i !== i) return say("Click the highlighted line, or press Undo to stop.");
        return stampOneWord(at, mouse);
      }
      if (tapping?.i === i) return stampWord(at, mouse);

      // One click too many after the last word mustn't move the line.
      if (tapped?.i === i && Date.now() - tapped.at < 1500) return;
      if (!playhead.isPlaying() && at < 100) return say("Press Play first, then click the line when it starts.");
      const { start } = lines[i];
      if (start !== null && armed !== i && Math.abs(at - start) > NEARBY_MS) {
        return say(`That line is already timed, at ${clock(start)}. To change it, press its ▶ and click it when it starts.`);
      }
      if (!wordMode) return setStart(i, at);
      if (tapping?.held) return;
      if (tapping) keepTapped(); // on to another line
      tapping = { i, times: [] };
      stampWord(at, mouse);
    }

    function stopTapping() {

      if (keepTapped()) return say("The words you clicked are kept, and the rest of the line is estimated. Undo takes it back.");
      tapping = null;
      guide();
      render();
    }

    function redoWord(i, k) {
      if (lines[i].start === null) return say("Time the line first. Then you can right-click its words.");
      if (!isPlayingThis()) return say("Play this song first.");
      if (tapping && tapping.i !== i) keepTapped();
      tapping = { i, only: k };

      playFrom(layOut(lines, song.duration)[i].words[k].start - RUN_UP_MS);
      say(`Click the highlighted line when "${rows[i].parts[k].textContent}" is sung.${
        k === rows[i].parts.length - 1 ? " Hold the mouse down until it stops." : ""}`);
      render();
    }

    // Calls done with when the mouse was let go, or null if it was just a click.
    function whileHeld(at, mouse, done) {
      const hold = tapping;
      const finish = () => {
        window.removeEventListener("pointerup", finish, true);
        window.removeEventListener("pointercancel", finish, true);
        if (tapping !== hold) return; // stopped or closed meanwhile
        const until = Math.round(position());
        tapped = { i: hold.i, at: Date.now() };
        done(until - at >= HELD_MS ? until : null);
      };
      if (!mouse) return finish();
      hold.held = true;
      window.addEventListener("pointerup", finish, true);
      window.addEventListener("pointercancel", finish, true);
      render();
    }

    function stampWord(at, mouse) {
      const { i, times, held } = tapping;
      if (held) return;
      const above = lines[i].voice === MAIN ? lines.findLast((line, j) => j < i && line.start !== null && line.voice === MAIN) : null;
      const after = times.length ? times[times.length - 1] : above?.start ?? -1;
      if (at <= after) {
        if (!times.length) tapping = null;
        say(times.length ? "Not yet. Wait for the underlined word." : `That's before the line above, which starts at ${clock(after)}. Nothing was changed.`);
        return render();
      }
      times.push(at);

      if (times.length < rows[i].parts.length) return render();
      whileHeld(at, mouse, (until) => {
        const changes = history.length;
        const { end } = lines[i];
        setStart(i, times[0], times, until ?? (end > times[times.length - 1] ? end : null));
        if (history.length === changes) { // it said why not
          tapping = null;
          return render();
        }
        if (lines.some(todo)) say("Those words are timed. Go on with the line with the border, or press ▶ to check this one.");

      });
    }

    function stampOneWord(at, mouse) {
      const { i, only: k, held } = tapping;
      if (held) return;
      const line = lines[i];
      const now = layOut(lines, song.duration)[i];
      const old = now.words.map((word) => word.start);
      if (k && at <= old[0]) return say("Not yet. Wait for the underlined word.");
      const finish = (until) => {
        const changes = history.length;
        const moved = moveWord(old, k, at, now.words[old.length - 1].end, !line.words);
        // An end that was set stays, unless the last word now starts after it.
        const end = until ?? (line.end > moved[moved.length - 1] ? line.end : null);
        setStart(i, moved[0], moved, end);
        if (history.length !== changes) say(`"${rows[i].parts[k].textContent}" is now at ${clock(at)}. Press ▶ next to the line to check.`);
      };
      if (k === old.length - 1) return whileHeld(at, mouse, finish);
      tapped = { i, at: Date.now() };
      finish(null);
    }

    function stampEnd(i) {
      if (!canStamp()) return;
      const at = Math.round(position());
      const { start, words } = lines[i];
      const lastWord = words ? words[words.length - 1] : start;
      if (at < lastWord + 100 || at > start + LONGEST_LINE_MS) {
        return say("Press ▶ next to the line first, then click End when its last word stops.");
      }
      setEnd(i, at);
    }

    function setEnd(i, ms) {
      const { start, words } = lines[i];
      const from = words ? words[words.length - 1] : start;
      if (ms < from + 100) {
        say(`That's not after ${words ? "its last word" : "its start"}, at ${clock(from)}. Nothing was changed.`);
        return render();
      }
      change(() => setLine(i, { end: ms }), i, true);
      say(`That line now ends at ${clock(ms)}. Press ▶ next to it to check.`);
    }

    // "Main line (yeah)" -> the line, and a background line for the part in brackets.
    function splitBrackets(line, part) {
      const [, main, extra] = /^(.*[^\s(].*?)\s+(\([^()]*\))$/.exec(line.text) ?? [];
      if (!main) return null;
      const count = splitWords(main).length;
      const times = line.start === null ? null : part.words.map((word) => word.start);
      return [
        { ...line, text: main, words: line.words && times.slice(0, count), end: null },
        { ...line, text: extra, start: times?.[count] ?? null, words: line.words && times.slice(count), voice: ADLIB },
      ];
    }

    // Words from number count on become a background line of their own.
    function backgroundFrom(i, count) {
      const line = lines[i];
      const cut = splitWords(line.text).reduce((texts, word, k, all) => {
        texts[k < count ? 0 : 1] += word.text + (word.split ? "|" : word.glued || k === all.length - 1 ? "" : " ");
        return texts;
      }, ["", ""]);
      change(() => {
        const times = line.start === null ? null : layOut(lines, song.duration)[i].words.map((word) => word.start);
        lines = sortLines(lines.flatMap((other, j) => (j !== i ? [other] : [
          { ...line, text: cut[0].trim(), words: line.words && times.slice(0, count), end: null },
          { ...line, text: cut[1], start: times?.[count] ?? null, words: line.words && times.slice(count), voice: ADLIB },
        ])));
      });

      say("That part is now a background line under its line. Press Undo to go back.");
    }

    // Lines with a part in brackets that isn't a background line yet.
    const unmarked = (line, i) =>
      line.voice !== ADLIB && ((i > 0 && /^\([^()]*\)$/.test(line.text)) || Boolean(splitBrackets({ ...line, start: null, words: null })));

    function markBrackets() {
      const count = lines.filter(unmarked).length;
      change(() => {
        const parts = layOut(lines, song.duration);
        lines = sortLines(lines.flatMap((line, i) =>
          !unmarked(line, i) ? [line] : splitBrackets(line, parts?.[i]) ?? [{ ...line, voice: ADLIB }]));
      });

      say(`${count === 1 ? "1 part in brackets is now a background line" : `${count} parts in brackets are now background lines`}. Press Undo to go back.`);
    }

    function setVoice(i, voice) {
      const line = lines[i];
      const on = line.voice !== voice;
      let split = false;
      change(() => {
        const both = on && voice === ADLIB ? splitBrackets(line, line.start === null ? null : layOut(lines, song.duration)[i]) : null;
        if (both) {
          split = true;
          lines = lines.flatMap((other, j) => (j !== i ? [other] : both));
        } else {
          setLine(i, { voice: on ? voice : MAIN });
        }
        lines = sortLines(lines);
      });

      if (split) say("The part in brackets is now a background line under its line.");
      else if (on && voice === ADLIB) say("That line now shows small under the line above. It can play at the same time.");
      else if (on) say("That line is now a second voice, shown on the other side. It can overlap other lines.");
    }

    function clearLine(i) {
      if (wordMode) {
        if (tapping && tapping.i !== i) keepTapped();
        tapping = null;
        if (lines[i].words) change(() => setLine(i, { words: null }), i - 1);
        say("That line's word times are cleared, and the line keeps its own time. Press its ▶ to click the words again, or press Undo.");
        return render();
      }
      change(() => setLine(i, { start: null, words: null, end: null }), i - 1);
      say("That line's timing is cleared. Press its ▶ and click it when it starts, or press Undo.");
    }

    function addLine(i) {
      let after = i; // past the line's adlibs
      if (lines[i].voice !== ADLIB) while (lines[after + 1]?.voice === ADLIB) after++;
      typeLine(after, "New line", "", (text) => {
        change(() => { lines = [...lines.slice(0, after + 1), newLine(text), ...lines.slice(after + 1)]; }, after);
        say("Line added. Mark it Voice 2 or Background if it plays along with another line. Switch to Record to time it.");
      }).placeholder = "Type the new line, then press Enter";
    }

    // Gives line i other text or splits, and keeps the times that still fit.
    function setText(i, text) {
      if (text === lines[i].text) return;
      const splits = text.includes("|") && text !== lines[i].text;
      change(() => {
        lines = lines.map((line, j) => (j === i ? retime(line, text) : line));
      }, i, true);
      if (splits) say("To time each syllable, turn on Word by word. To redo just one, right-click it in Record.");

    }

    // The whole line in a box, to change its words or splits.
    function editLine(i, text) {
      const input = typeLine(i, "Text of this line", text, (typed) => setText(i, typed));
      input.setSelectionRange(text.length, text.length);
      say("Change the text, or put a | where a word should split, like beau|ti|ful. Enter keeps it, Esc cancels.");
    }

    // One word, with a gap between its letters to click where it should split.
    function openWord(i, k) {
      closeBoxes();
      const line = lines[i];
      const parts = splitWords(line.text);
      let first = k; // its first syllable
      while (first && parts[first - 1].glued) first--;
      let last = k;
      while (parts[last].glued) last++;
      const n = parts.slice(0, first).filter((part) => !part.glued).length;
      const chunks = line.text.split(" ");
      const word = chunks[n];
      const set = (text) => {
        setText(i, tidySplits(chunks.map((chunk, j) => (j === n ? text : chunk)).join(" ")));
        openWord(i, first);
      };

      const box = make("div", "lyrics-card-word");
      const letters = plain(word).match(/.\p{M}*/gu) ?? [];
      const cuts = new Set();
      word.split("|").reduce((at, part) => {
        const next = at + (part.match(/.\p{M}*/gu)?.length ?? 0);
        cuts.add(next);
        return next;
      }, 0);
      const spelled = make("div", "lyrics-card-letters");
      const isWord = (part) => /[\p{L}\p{N}]/u.test(part);
      letters.forEach((letter, at) => {
        const can = at && isWord(letters.slice(0, at).join("")) && isWord(letters.slice(at).join("")) &&
          !SINGLE.test(letters[at - 1] + letter); // those are split already
        if (can) {
          const gap = make("button", `lyrics-card-gap${cuts.has(at) ? " lyrics-card-cut" : ""}`);
          gap.type = "button";
          gap.title = cuts.has(at) ? "Join here" : "Split here";
          gap.setAttribute("aria-label", `${gap.title}: ${letters.slice(0, at).join("")}, ${letters.slice(at).join("")}`);
          gap.addEventListener("click", () => {
            if (!cuts.delete(at)) cuts.add(at);
            set(letters.map((each, j) => (j && cuts.has(j) ? "|" : "") + each).join(""));
          });
          spelled.append(gap);
        }
        spelled.append(make("span", "", letter));
      });
      box.append(spelled);

      const guess = guessSyllables(plain(word));
      if (guess !== word && guess.includes("|")) {
        box.append(makeButton(`Split as ${guess.replace(/\|/g, "·")}`, () => set(guess), "lyrics-card-small"));
      }
      if (word.includes("|")) box.append(makeButton("Join", () => set(plain(word)), "lyrics-card-small"));
      if (first && line.voice !== ADLIB) {
        const background = makeButton("Background from here", () => backgroundFrom(i, first), "lyrics-card-small");
        background.title = "This word and the ones after it become a background line";
        box.append(background);
      }
      const done = makeButton("✕", () => { closeBoxes(); guide(); }, "lyrics-card-small lyrics-card-round");
      done.title = "Close";
      done.setAttribute("aria-label", "Close");
      box.append(done);
      rows[i].row.after(box);
      rows[i].parts.forEach((part, j) => {
        if (j >= first && j <= last) part.dataset.picked = "";
      });
      if (letters.length > 1) say("Click between two letters to split the word there. Click a split to join it again.");
    }

    function closeBoxes() {
      for (const box of list.querySelectorAll(".lyrics-card-word, .lyrics-card-new")) box.remove();
      for (const part of list.querySelectorAll("[data-picked]")) delete part.dataset.picked;
    }

    // A box under line i to type in. done gets the text, unless it's cancelled or empty.
    function typeLine(i, label, value, use) {
      closeBoxes();
      const input = make("input", "lyrics-card-new");
      input.value = value;
      input.setAttribute("aria-label", label);
      let done = false;
      const finish = (keep) => {
        if (done) return;
        done = true;
        const text = keep ? cleanPaste(input.value)[0] : null;
        input.remove();
        if (text) use(text);
      };
      input.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Enter") finish(true);
        if (event.key === "Escape") finish(false);
      });
      input.addEventListener("blur", () => finish(true));
      rows[i].row.after(input);
      input.focus();
      return input;
    }

    function undo() {
      if (tapping) {
        // Take back the last word, or stop if there is none.
        const word = tapping.times?.pop();
        if (word === undefined) return stopTapping();
        seek(word - RUN_UP_MS);
        return render();
      }
      if (!history.length) return;
      closeBoxes();
      const before = lines;
      ({ lines, writers } = history.pop());
      undoable = false;
      if (lines.length) base = lines;
      armed = -1;
      keepDraft();
      if (!sameTexts(lines, before)) buildRows();
      const again = lines.length === before.length
        ? lines.findIndex((line, j) => todo(line) && !todo(before[j])) : -1;
      target = again >= 0 ? again : lines.findIndex(todo);

      if (!editing && again >= 0 && isPlayingThis()) seek(before[again].start - RUN_UP_MS); // to have another go
      guide();
      render();
    }

    function shift(by) {
      const step = Math.max(by, -Math.min(...lines.map((line) => line.start))); // nothing before 0:00
      if (!step) return;
      change(() => {
        lines = lines.map((line) => ({
          ...line,
          start: line.start + step,
          words: line.words?.map((word) => word + step) ?? null,
          end: line.end === null ? null : line.end + step,
        }));
      });
    }

    // ---- The running clock ----

    const timer = setInterval(() => {
      if (!list.isConnected) { // window closed, or saved
        clearInterval(timer);
        playhead.stop();
        return;
      }
      if (document.hidden) return;
      const at = position();
      const label = isPlayingThis() && playhead.isPlaying() ? "Pause" : "Play";
      if (playButton.textContent !== label) playButton.textContent = label;
      if (!dragging) {
        if (Math.abs(slider.value - at) >= 250) slider.value = at; // less than that can't be seen
        put(now, "textContent", clock(at));
      }
      // Move on with the song: to the next line to time, or back to one that was left out.
      const passed = (line) => line.start !== null && at > line.start + 1500;
      if (!tapping && target >= 0 && passed(lines[target]) && lines.some(todo)) {
        const ahead = lines.findIndex((line, j) => j > target && todo(line) && !passed(line));
        target = ahead >= 0 ? ahead : lines.findIndex(todo);
      }
      draw(shownAt());
    }, 50);

    async function lookUp() {
      let found = null;
      try {
        found = await actions.lookUp();
      } catch (error) {
        console.warn(TAG, "Couldn't look up the song's lyrics:", error);
      }
      box.placeholder = PASTE_HERE;
      foundWriters(found?.writers, true);
      // Never replace what was pasted meanwhile.
      if (!found || lines.length || box.value || !list.isConnected) return;
      base = lines = found.lines;
      const timed = missing() < lines.length;
      if (timed) wordMode = wordBox.checked = found.byWord;
      target = lines.findIndex(todo);

      box.value = textOf(lines);
      buildRows();
      render();
      say(`These are the lyrics this song already has${!timed ? ". Open Record to time them"
        : byWord ? ", timed word by word. Open Record to check or change the times" : ", with their times. Open Record to check or change them"}.`);
    }

    buildRows();
    guide();
    render();
    if (actions.notice) say(actions.notice);
    if (actions.file) importFile(actions.file);
    if (actions.lookUp) lookUp();
    lookUpWriters();
    return () => { if (!lines.length) box.focus(); };
  }

  function fail(message, error) {
    console.error(TAG, message, error);
    window.Spicetify?.showNotification?.(message, true);
  }

  // ---- The card ----

  const card = make("section");
  card.id = CARD_ID;
  const inner = make("div");
  const header = make("div");
  const heading = make("h2");
  const openCurrent = () => {
    const song = currentSong();
    if (song) openEditor(song);
  };
  const headingButton = make("button", "lyrics-card-heading", "Lyrics"); // opens the editor too
  headingButton.type = "button";
  headingButton.addEventListener("click", openCurrent);
  heading.append(headingButton);
  header.append(heading);
  const row = make("div", "lyrics-card-row");
  const text = make("div", "lyrics-card-text");
  const title = make("span", "lyrics-card-title");
  const subtitle = make("span", "lyrics-card-subtitle");
  text.append(title, subtitle);
  const action = makeButton("Add", openCurrent);
  row.append(text, action);
  inner.append(header, row);
  card.append(inner);

  const PANELS = "#Desktop_PanelContainer_Id, .main-nowPlayingView-container, aside.NowPlayingView";
  const SECTION = "section, .main-nowPlayingView-section";

  function creditsLabel() {
    try {
      const label = window.Spicetify?.Locale?.get?.("web-player.now-playing-view.credits");
      if (typeof label === "string" && label) return label;
    } catch { /* use the English one */ }
    return "Credits";
  }

  function findCredits() {
    const label = creditsLabel();
    for (const panel of document.querySelectorAll(PANELS)) {
      for (const h2 of panel.querySelectorAll("h2")) {
        if (card.contains(h2)) continue;
        const name = h2.textContent.trim();
        if (name === label || name === "Credits") return { h2, section: h2.closest(SECTION) };
      }
    }
    return null;
  }

  // Spotify's class names change between versions, so borrow them from Credits itself.
  function matchStyle({ h2, section }) {
    const borrow = (element, from, own = "") => {
      const wanted = `${from?.className ?? ""} ${own}`.trim();
      if (element.className !== wanted) element.className = wanted;
    };
    borrow(card, section);
    borrow(inner, section.firstElementChild, "lyrics-card-inner");
    borrow(header, h2.parentElement, "lyrics-card-header");
    borrow(heading, h2);
    for (const { name, value } of h2.attributes) {
      if (name.startsWith("data-encore")) heading.setAttribute(name, value);
    }
  }

  let shownUri = null;
  let place = null; // the Credits the card was put under
  async function refresh(force = false) {
    if (!spicyExtrasOn()) {
      card.remove();
      shownUri = place = null;
      const close = closeEditor;
      closeEditor = () => {};
      close(); // keeps unsaved changes
      return;
    }
    const song = currentSong();
    if (!force && song && song.uri === shownUri && place?.h2.isConnected && place.h2.textContent === place.label &&
      card.isConnected && place.section.nextElementSibling === card) return; // still in place
    const credits = song && findCredits();
    place = credits?.section ? { ...credits, label: credits.h2.textContent } : null;
    if (!place) {
      card.remove();
      return;
    }
    matchStyle(credits);
    if (credits.section.nextElementSibling !== card) credits.section.after(card);

    if (!force && song.uri === shownUri) return;
    shownUri = song.uri;
    let ttml;
    try {
      ttml = await load(song.uri);
    } catch (error) {
      console.warn(TAG, "Couldn't check for saved lyrics:", error);
    }
    if (shownUri !== song.uri) return; // skipped on meanwhile
    const saved = Boolean(ttml);
    const waiting = Boolean(drafts.get(song.uri));
    title.textContent = waiting ? "Changes not saved" : saved ? "Lyrics saved" : "Add lyrics";
    subtitle.textContent = waiting ? "Press Edit, then Save" : saved ? "Shown in Spicy Lyrics" : "Paste or time them yourself";
    action.textContent = saved || waiting ? "Edit" : "Add";
  }

  const style = make("style");
  style.textContent = `
.lyrics-card-inner { display: flex; flex-direction: column; gap: 12px; }
.lyrics-card-heading { padding: 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing: inherit; cursor: pointer; }
.lyrics-card-heading:hover { text-decoration: underline; }
.lyrics-card-heading:focus-visible { outline: 2px solid var(--spice-text, #fff); outline-offset: 2px; }
.lyrics-card-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.lyrics-card-text { display: flex; flex-direction: column; min-width: 0; }
.lyrics-card-title { color: var(--spice-text, #fff); font-size: 16px; line-height: 1.5; }
.lyrics-card-subtitle { color: var(--spice-subtext, #b3b3b3); font-size: 14px; line-height: 1.5; }
.lyrics-card-secondary {
  flex-shrink: 0; min-height: 32px; padding: 3px 16px; cursor: pointer;
  border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 9999px; background: transparent;
  color: var(--spice-text, #fff); font: inherit; font-size: 12px; font-weight: 700;
}
.lyrics-card-secondary:hover { background: rgba(255, 255, 255, .07); }
.lyrics-card-secondary:focus-visible { outline: 2px solid var(--spice-text, #fff); outline-offset: 2px; }
.lyrics-card-secondary:disabled { opacity: .4; cursor: default; }
.lyrics-card-primary { background: var(--spice-text, #fff); color: var(--spice-main, #121212); }
.lyrics-card-primary:hover { background: var(--spice-text, #fff); opacity: .9; }
.Root__main-view.lyrics-card-open { isolation: isolate; }
.lyrics-card-panel {
  position: absolute; inset: 0; z-index: 20; display: flex; flex-direction: column; border-radius: inherit;
  background: var(--spice-main, #121212); color: var(--spice-subtext, #b3b3b3);
}
/* The page underneath can't be seen, so it needn't be drawn. */
.Root__main-view.lyrics-card-open > :not(.lyrics-card-panel) { visibility: hidden !important; }
.lyrics-card-bar, .lyrics-card-panel .lyrics-card-editor { box-sizing: border-box; width: 100%; padding: 0 24px; }
.lyrics-card-bar { display: flex; align-items: center; justify-content: space-between; padding-top: 24px; padding-bottom: 12px; }
.lyrics-card-bar h1 { margin: 0; color: var(--spice-text, #fff); font-size: 32px; font-weight: 700; line-height: 1.2; }
.lyrics-card-close {
  display: grid; place-items: center; width: 32px; height: 32px; padding: 0; cursor: pointer; font-size: 14px;
  border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 50%; background: none; color: var(--spice-text, #fff);
}
.lyrics-card-close:hover { background: rgba(255, 255, 255, .1); }
.lyrics-card-scroll { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow-y: auto; }
.lyrics-card-panel .lyrics-card-editor { flex: 1 0 auto; padding-bottom: 24px; }
.lyrics-card-editor { display: flex; flex-direction: column; gap: 12px; }
.lyrics-card-editor > * { flex-shrink: 0; }
.lyrics-card-editor p { margin: 0; }
.lyrics-card-song { color: var(--spice-text, #fff); font-weight: 700; }
.lyrics-card-error { color: #ff8a80; font-size: 14px; }
.lyrics-card-note { color: var(--spice-subtext, #b3b3b3); font-size: 14px; }
.lyrics-card-paste { display: flex; flex: 1 1 0; flex-direction: column; gap: 8px; min-height: 170px; }
.lyrics-card-writers-row { display: flex; align-items: center; gap: 12px; color: var(--spice-text, #fff); font-size: 14px; font-weight: 700; }
.lyrics-card-writers {
  flex: 1; min-width: 0; box-sizing: border-box; padding: 8px 12px; font: inherit; font-weight: 400;
  border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 8px; background: var(--spice-main, #121212); color: var(--spice-text, #fff);
}
.lyrics-card-saved { display: flex; flex: 1 1 0; flex-direction: column; min-height: 220px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--spice-misc, #7c7c7c) transparent; border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 8px; }
.lyrics-card-saved .lyrics-card-row { flex-shrink: 0; padding: 8px 16px; }
.lyrics-card-link { flex: 1; padding: 0; border: 0; background: none; font: inherit; text-align: start; cursor: pointer; }
.lyrics-card-link:hover .lyrics-card-title { text-decoration: underline; }
.lyrics-card-link:focus-visible { outline: 2px solid var(--spice-text, #fff); outline-offset: 2px; }
.lyrics-card-saved .lyrics-card-row:hover { background: rgba(255, 255, 255, .07); }
.lyrics-card-files { display: flex; flex-wrap: wrap; gap: 8px; margin-right: auto; }
.lyrics-card-editor textarea {
  flex: 1 1 0; min-height: 0; width: 100%; scrollbar-width: thin; scrollbar-color: var(--spice-misc, #7c7c7c) transparent; padding: 12px; resize: none; box-sizing: border-box;
  border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 8px;
  background: var(--spice-main, #121212); color: var(--spice-text, #fff); font: inherit; font-size: 14px; line-height: 1.5;
}
.lyrics-card-player { display: flex; align-items: center; gap: 8px; }
.lyrics-card-play { min-width: 76px; }
.lyrics-card-slider { flex: 1; min-width: 60px; accent-color: var(--spice-text, #fff); cursor: pointer; }
.lyrics-card-now { min-width: 52px; text-align: right; font-size: 14px; font-variant-numeric: tabular-nums; }
.lyrics-card-lines {
  flex: 1 1 0; position: relative; min-height: 220px; box-sizing: border-box; padding: 6px 0; overflow-y: auto;
  container-type: size; scrollbar-width: thin; scrollbar-color: var(--spice-misc, #7c7c7c) transparent;
  border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 8px;
}
.lyrics-card-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.lyrics-card-switch { display: flex; flex-shrink: 0; align-items: center; gap: 8px; color: var(--spice-text, #fff); font-size: 14px; cursor: pointer; }
.lyrics-card-switch input {
  appearance: none; position: relative; width: 36px; height: 20px; margin: 0; border-radius: 10px; cursor: pointer;
  background: var(--spice-misc, #7c7c7c);
}
.lyrics-card-switch input::after {
  content: ""; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%;
  background: var(--spice-text, #fff);
}
.lyrics-card-switch input:checked { background: var(--spice-button-active, #1ed760); }
.lyrics-card-switch input:checked::after { transform: translateX(16px); }
.lyrics-card-switch input:focus-visible { outline: 2px solid var(--spice-text, #fff); outline-offset: 2px; }
.lyrics-card-small { min-height: 26px; padding: 2px 10px; font-size: 11px; }
.lyrics-card-singing .lyrics-card-words span { color: color-mix(in srgb, currentColor 45%, transparent); }
.lyrics-card-singing .lyrics-card-words .lyrics-card-sung { color: inherit; }
.lyrics-card-singing .lyrics-card-words .lyrics-card-now-word { color: inherit; text-decoration: underline; text-underline-offset: 5px; }
.lyrics-card-line { display: flex; align-items: center; gap: 8px; padding: 0 8px; color: var(--spice-subtext, #b3b3b3); content-visibility: auto; contain-intrinsic-size: auto 56px; } /* not laid out or drawn while scrolled out of view */
.lyrics-card-tools { display: flex; flex-shrink: 0; align-items: center; gap: 6px; }
.lyrics-card-tools .lyrics-card-small { color: var(--spice-subtext, #b3b3b3); }
.lyrics-card-line:hover .lyrics-card-small, .lyrics-card-next .lyrics-card-small, .lyrics-card-waiting .lyrics-card-small { color: var(--spice-text, #fff); }
.lyrics-card-line .lyrics-card-chosen.lyrics-card-chosen { background: var(--spice-text, #fff); color: var(--spice-main, #121212); }
.lyrics-card-round { width: 26px; padding: 0; }
.lyrics-card-top .lyrics-card-song { flex: 1; min-width: 0; }
.lyrics-card-modes { display: flex; flex-shrink: 0; gap: 2px; padding: 2px; border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 9999px; }
.lyrics-card-modes .lyrics-card-small { border-color: transparent; padding: 2px 14px; font-size: 12px; }
.lyrics-card-modes .lyrics-card-chosen.lyrics-card-chosen { background: var(--spice-text, #fff); color: var(--spice-main, #121212); }
.lyrics-card-lines:not(.lyrics-card-editing) .lyrics-card-to-edit, .lyrics-card-editing .lyrics-card-to-record { display: none; }
.lyrics-card-editing .lyrics-card-time { display: none; }
.lyrics-card-lines.lyrics-card-editing { flex-grow: 3; }
.lyrics-card-editing .lyrics-card-words span:hover { border-radius: 4px; background: rgba(255, 255, 255, .12); }
.lyrics-card-editing .lyrics-card-words [data-picked] { border-radius: 4px; background: rgba(255, 255, 255, .28); color: var(--spice-text, #fff); }
.lyrics-card-word { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 4px 16px 10px; padding: 8px 12px; border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 6px; }
.lyrics-card-letters { display: flex; flex: 1; flex-wrap: wrap; align-items: center; color: var(--spice-text, #fff); font-size: 24px; line-height: 36px; }
.lyrics-card-gap { position: relative; width: 14px; height: 36px; padding: 0; border: 0; background: none; cursor: pointer; }
.lyrics-card-gap::after { content: ""; position: absolute; top: 4px; bottom: 4px; left: 6px; width: 2px; border-radius: 1px; background: var(--spice-misc, #7c7c7c); opacity: .5; }
.lyrics-card-gap:hover::after, .lyrics-card-gap:focus-visible::after, .lyrics-card-cut::after { background: var(--spice-text, #fff); opacity: 1; }
.lyrics-card-dot { padding: 0 1px; color: var(--spice-subtext, #b3b3b3); font-style: normal; }
.lyrics-card-new {
  box-sizing: border-box; width: calc(100% - 32px); margin: 4px 16px; padding: 10px 12px; font: inherit; font-size: 18px;
  border: 1px solid var(--spice-misc, #7c7c7c); border-radius: 6px; background: var(--spice-main, #121212); color: var(--spice-text, #fff);
}
.lyrics-card-hint { min-height: 28px; line-height: 28px; }
@container (max-width: 900px) {
  .lyrics-card-line { flex-wrap: wrap; }
  .lyrics-card-tools { width: 100%; justify-content: flex-end; padding-bottom: 6px; }
}
.lyrics-card-from { width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: none; color: inherit; font-size: 12px; cursor: pointer; }
.lyrics-card-from:hover { background: rgba(255, 255, 255, .1); }
.lyrics-card-from:disabled { visibility: hidden; }
.lyrics-card-time { width: 62px; padding: 4px; border: 1px solid transparent; border-radius: 4px; background: none; color: inherit; font: inherit; font-size: 13px; font-variant-numeric: tabular-nums; }
.lyrics-card-time:hover, .lyrics-card-time:focus { border-color: var(--spice-misc, #7c7c7c); }
.lyrics-card-words { flex: 1; min-height: 56px; padding: 6px 12px; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; font-size: 18px; line-height: 1.3; text-align: left; text-align: start; cursor: pointer; }
.lyrics-card-line:not(.lyrics-card-waiting) .lyrics-card-words:hover { box-shadow: inset 0 0 0 1px var(--spice-misc, #7c7c7c); }
.lyrics-card-second .lyrics-card-words { text-align: end; }
.lyrics-card-adlib .lyrics-card-words { min-height: 40px; padding-inline-start: 36px; font-size: 14px; }
.lyrics-card-next, .lyrics-card-waiting { color: var(--spice-text, #fff); }
.lyrics-card-waiting .lyrics-card-words { box-shadow: inset 0 0 0 2px var(--spice-text, #fff); }
.lyrics-card-end::placeholder { color: inherit; opacity: .5; }
.lyrics-card-end:disabled { visibility: hidden; }
/* Only colours: a change of size would move every line below it. */
.lyrics-card-next .lyrics-card-words { background: rgba(255, 255, 255, .16); }
.lyrics-card-editor [hidden] { display: none; }
.lyrics-card-buttons { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
`;
  document.head.append(style);

  // Spotify rebuilds the panel at song changes and when it's reopened, so keep checking.
  setInterval(() => { if (!document.hidden) refresh(); }, 500);
  window.addEventListener("wa-spicy", () => refresh());
  refresh();

  window.__lyricsCard = { cleanPaste, toTtml, fromTtml, fromSpicy, keepTiming, layOut, moveWord, splitWords, timeWords, guessSplits, retime, tidySplits, fromLrc, readFile, cleanWriters, findWriters, openSaved, openFolder, stamp, unstamp, songOf };
})();

// ===================== Untimed lyrics look like timed ones =====================
//
// Spicy Lyrics draws lyrics without timing ("Static") smaller and thinner than
// timed ones. This gives them the size and weight timed lines have in every view,
// wherever they came from. They stay fully lit, as no line is "the current one".
(function untimedLyricsLook() {
  const STYLE_ID = "untimed-lyrics-look";
  if (document.getElementById(STYLE_ID)) return;

  // "inherit" takes the size each view sets for timed lyrics, Lyrics Size setting included.
  const css = `
#SpicyLyricsPage.SpicyRenderer .LyricsContainer .LyricsContent .SpicyLyricsScrollContainer.SpicyLyricsScrollContainer[data-lyrics-type="Static"] {
  --DefaultLyricsSize: inherit;
}
#SpicyLyricsPage.SpicyRenderer .LyricsContainer .LyricsContent .SpicyLyricsScrollContainer[data-lyrics-type="Static"] .line {
  font-weight: 700 !important;
}`;

  function addTo(doc) {
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = css;
    doc.head.append(style);
    const sync = () => { style.disabled = !spicyExtrasOn(); };
    sync();
    window.addEventListener("wa-spicy", sync);
    // The popup goes away, and shouldn't be kept in memory by this.
    if (doc !== document) doc.defaultView.addEventListener("pagehide", () => window.removeEventListener("wa-spicy", sync));
  }

  addTo(document);
  // The popup is a window of its own and only gets Spicy Lyrics' styles.
  window.documentPictureInPicture?.addEventListener("enter", (event) => addTo(event.window.document));
})();

