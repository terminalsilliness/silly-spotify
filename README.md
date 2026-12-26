# Silly Spotify

A silly spotify theme built on the Subtle Outline theme, for Windows and macOS.

![Silly Spotify preview](images/preview.png)

## Features

1. Wikipedia artist biographies
2. Redesigned Home page
3. 13 colour presets, with Graphite as the default
4. Nicer top bar
5. Cleaner artist, playlist, album and profile pages
6. Customization: fine-tune the colours, window layout and library size
7. Optional extras for [Spicy Lyrics](https://github.com/Spikerko/spicy-lyrics): lyrics from Spotify and LRCLIB when it has none, and an editor for adding, timing, importing and exporting your own

Click the paintbrush in the top bar to open the settings. If you don't use Spicy Lyrics, turn off **Lyrics finder and editor** there.

## Lyrics editor

Paste the lyrics, split words, and mark second voices and background vocals in **Edit**:

![Editing lyrics](images/lyrics-edit.png)

Then click along with the song in **Record** to time each line or word:

![Timing lyrics](images/lyrics-record.png)

## Editing

`reworked-spotify.js` is generated from `src/`, so edit the files there and run `src/build.ps1` (Windows).

## Credits

- **Simple Outline** by [Droidiar](https://github.com/Droidiar): the original outlined theme (`user.css` and the Droid colour scheme).
- **Subtle Outline** and **Reworked Spotify** by [terminalsilliness](https://github.com/terminalsilliness).
- Extra lyrics come from [LRCLIB](https://lrclib.net). To look a song up, its title and artist are sent there.
- Wikipedia text is available under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
