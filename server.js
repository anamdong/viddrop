"use strict";

const express = require("express");
const fs = require("fs");
const fsp = fs.promises;
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const TEMP_ROOT = path.join(os.tmpdir(), "video-downloader-01");

const ALLOWED_HOST_PATTERNS = [
  /(^|\.)youtube\.com$/i,
  /(^|\.)youtu\.be$/i,
  /(^|\.)vimeo\.com$/i,
  /(^|\.)pinterest\.com$/i,
  /(^|\.)pin\.it$/i
];

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function isAllowedUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);

    if (!["http:", "https:"].includes(parsed.protocol)) {
      return false;
    }

    const host = parsed.hostname.toLowerCase();
    return ALLOWED_HOST_PATTERNS.some((pattern) => pattern.test(host));
  } catch (_error) {
    return false;
  }
}

function runBinary(binary, args) {
  return new Promise((resolve) => {
    const child = spawn(binary, args, { stdio: "ignore" });

    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
}

async function checkRequiredTools() {
  const [ytDlpOk, ffmpegOk] = await Promise.all([
    runBinary("yt-dlp", ["--version"]),
    runBinary("ffmpeg", ["-version"])
  ]);

  const missing = [];
  if (!ytDlpOk) missing.push("yt-dlp");
  if (!ffmpegOk) missing.push("ffmpeg");
  return missing;
}

async function ensureTempRoot() {
  await fsp.mkdir(TEMP_ROOT, { recursive: true });
}

function findDownloadedPath(stdout, prefixId) {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines.reverse()) {
    if (line.includes(prefixId) && path.isAbsolute(line)) {
      return line;
    }
  }

  return null;
}

async function fallbackFindByPrefix(prefixId) {
  const files = await fsp.readdir(TEMP_ROOT);
  const matched = files
    .filter((name) => name.startsWith(prefixId))
    .filter((name) => !name.endsWith(".part") && !name.endsWith(".ytdl"))
    .map((name) => path.join(TEMP_ROOT, name));

  if (matched.length === 0) {
    return null;
  }

  const withStats = await Promise.all(
    matched.map(async (filePath) => {
      const stats = await fsp.stat(filePath);
      return { filePath, mtimeMs: stats.mtimeMs };
    })
  );

  withStats.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return withStats[0].filePath;
}

function runYtDlpDownload(videoUrl, outputTemplate, prefixId) {
  return new Promise((resolve, reject) => {
    const args = [
      "--no-playlist",
      "--no-warnings",
      "--no-progress",
      "--restrict-filenames",
      "-f",
      "bv*+ba/best",
      "--merge-output-format",
      "mp4",
      "--print",
      "after_move:filepath",
      "-o",
      outputTemplate,
      videoUrl
    ];

    const child = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });

    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });

    child.once("error", (error) => {
      reject(new Error(`Failed to start yt-dlp: ${error.message}`));
    });

    child.once("close", async (code) => {
      if (code !== 0) {
        const details = stderr.trim() || stdout.trim() || `Exit code ${code}`;
        reject(new Error(details));
        return;
      }

      const fromStdout = findDownloadedPath(stdout, prefixId);
      if (fromStdout) {
        resolve(fromStdout);
        return;
      }

      try {
        const fallbackPath = await fallbackFindByPrefix(prefixId);
        if (fallbackPath) {
          resolve(fallbackPath);
          return;
        }
        reject(new Error("Download finished but output file was not found."));
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function cleanupByPrefix(prefixId) {
  try {
    const files = await fsp.readdir(TEMP_ROOT);
    const targets = files.filter((name) => name.startsWith(prefixId));
    await Promise.all(
      targets.map(async (name) => {
        const fullPath = path.join(TEMP_ROOT, name);
        try {
          await fsp.unlink(fullPath);
        } catch (_error) {
          // Ignore cleanup failures for temp artifacts.
        }
      })
    );
  } catch (_error) {
    // Ignore cleanup failures for temp artifacts.
  }
}

app.post("/api/download", async (req, res) => {
  const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";

  if (!rawUrl) {
    res.status(400).json({ error: "Please provide a video URL." });
    return;
  }

  if (!isAllowedUrl(rawUrl)) {
    res.status(400).json({
      error: "Only YouTube, Vimeo, and Pinterest links are supported."
    });
    return;
  }

  const missingTools = await checkRequiredTools();
  if (missingTools.length > 0) {
    res.status(500).json({
      error: `Missing required tool(s): ${missingTools.join(", ")}. Install both yt-dlp and ffmpeg, then retry.`
    });
    return;
  }

  await ensureTempRoot();
  const prefixId = `dl-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const outputTemplate = path.join(TEMP_ROOT, `${prefixId}-%(title).80s.%(ext)s`);

  let downloadedPath;
  try {
    downloadedPath = await runYtDlpDownload(rawUrl, outputTemplate, prefixId);
  } catch (error) {
    await cleanupByPrefix(prefixId);
    res.status(500).json({
      error: `Download failed: ${error.message}`
    });
    return;
  }

  const prefixLabel = `${prefixId}-`;
  const baseName = path.basename(downloadedPath);
  const finalName = baseName.startsWith(prefixLabel)
    ? baseName.slice(prefixLabel.length)
    : baseName;
  res.download(downloadedPath, finalName, async (downloadError) => {
    await cleanupByPrefix(prefixId);
    if (downloadError && !res.headersSent) {
      res.status(500).json({ error: "Could not send the downloaded file." });
    }
  });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Video downloader running on http://localhost:${PORT}`);
});
