"use strict";

const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const fs = require("fs");
const fsp = fs.promises;
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const TEMP_ROOT = path.join(os.tmpdir(), "viddrop");
const PATH_FALLBACKS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin"
];

const ALLOWED_HOST_PATTERNS = [
  /(^|\.)youtube\.com$/i,
  /(^|\.)youtu\.be$/i,
  /(^|\.)vimeo\.com$/i,
  /(^|\.)pinterest\.com$/i,
  /(^|\.)pin\.it$/i
];

function buildChildEnv() {
  const currentPathParts = (process.env.PATH || "")
    .split(":")
    .map((value) => value.trim())
    .filter(Boolean);
  const mergedPath = [...new Set([...PATH_FALLBACKS, ...currentPathParts])];
  return {
    ...process.env,
    PATH: mergedPath.join(":")
  };
}

const CHILD_ENV = buildChildEnv();

function createMainWindow() {
  const mainWindow = new BrowserWindow({
    width: 980,
    height: 700,
    minWidth: 760,
    minHeight: 580,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "..", "public", "index.html"));
}

function runBinary(binary, args) {
  return new Promise((resolve) => {
    const child = spawn(binary, args, {
      stdio: "ignore",
      env: CHILD_ENV
    });
    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
}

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

    const child = spawn("yt-dlp", args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: CHILD_ENV
    });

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

async function moveOrCopy(sourcePath, destPath) {
  try {
    await fsp.rename(sourcePath, destPath);
    return;
  } catch (_error) {
    await fsp.copyFile(sourcePath, destPath);
    await fsp.unlink(sourcePath);
  }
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

function defaultSavePath() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `video-${stamp}.mp4`;
  return path.join(app.getPath("downloads"), fileName);
}

ipcMain.handle("download-video", async (_event, payload) => {
  const rawUrl = typeof payload?.url === "string" ? payload.url.trim() : "";

  if (!rawUrl) {
    return { ok: false, error: "Please provide a video URL." };
  }

  if (!isAllowedUrl(rawUrl)) {
    return {
      ok: false,
      error: "Only YouTube, Vimeo, and Pinterest links are supported."
    };
  }

  const missingTools = await checkRequiredTools();
  if (missingTools.length > 0) {
    return {
      ok: false,
      error: `Missing required tool(s): ${missingTools.join(", ")}. Install both tools and retry.`
    };
  }

  const saveDialog = await dialog.showSaveDialog({
    title: "Save Video",
    defaultPath: defaultSavePath(),
    filters: [{ name: "MP4 Video", extensions: ["mp4"] }]
  });

  if (saveDialog.canceled || !saveDialog.filePath) {
    return { ok: false, cancelled: true };
  }

  const savePath = saveDialog.filePath.toLowerCase().endsWith(".mp4")
    ? saveDialog.filePath
    : `${saveDialog.filePath}.mp4`;

  await ensureTempRoot();
  const prefixId = `dl-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const outputTemplate = path.join(TEMP_ROOT, `${prefixId}-%(title).80s.%(ext)s`);

  let downloadedPath;
  try {
    downloadedPath = await runYtDlpDownload(rawUrl, outputTemplate, prefixId);
    await moveOrCopy(downloadedPath, savePath);
    await cleanupByPrefix(prefixId);
    return { ok: true, filePath: savePath };
  } catch (error) {
    await cleanupByPrefix(prefixId);
    return {
      ok: false,
      error: `Download failed: ${error.message}`
    };
  }
});

app.whenReady().then(() => {
  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
