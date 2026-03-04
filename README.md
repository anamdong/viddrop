# VidDrop Desktop App

Desktop app to paste a YouTube/Vimeo/Pinterest URL and download video as MP4 with audio.

## Requirements

- macOS
- Node.js 18+
- `yt-dlp`
- `ffmpeg`

Install tools (Homebrew):

```bash
brew install yt-dlp ffmpeg
```

## One-Time Setup

```bash
npm install
```

## Run As Desktop App (Development)

```bash
npm start
```

## Build A Double-Clickable macOS App

```bash
npm run package:mac
```

After build, open:

- `dist/VidDrop-<version>.dmg` (installer)
- or `dist/mac-*/VidDrop.app` (app bundle, arch-specific folder)

Then you can launch from Finder without terminal commands.

## Build For Sharing (Recommended)

Use this when sending to other people:

```bash
npm run package:mac:share
```

This creates:

- `dist/VidDrop-<version>-arm64-signed.dmg`
- `dist/VidDrop-<version>-arm64-signed-mac.zip`
- `dist/SHA256SUMS.txt`

If macOS blocks first launch on recipient machines, use right-click `Open`, or run:

```bash
xattr -dr com.apple.quarantine /Applications/VidDrop.app
```

## Optional Web Mode

If you still want browser mode:

```bash
npm run start:web
```

Open `http://localhost:3000`.

## Notes

- Supported domains are restricted to YouTube, Vimeo, and Pinterest.
- Download only videos you own or are allowed to download.
