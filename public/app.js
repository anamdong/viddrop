"use strict";

const form = document.getElementById("downloadForm");
const urlInput = document.getElementById("videoUrl");
const downloadBtn = document.getElementById("downloadBtn");
const statusEl = document.getElementById("status");
const hasDesktopApi = typeof window.videoDownloader?.downloadVideo === "function";

function setStatus(message, kind = "neutral") {
  statusEl.textContent = message;
  statusEl.classList.remove("error", "success");
  if (kind === "error") statusEl.classList.add("error");
  if (kind === "success") statusEl.classList.add("success");
}

function parseFilenameFromDisposition(disposition) {
  if (!disposition) return null;

  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match && utf8Match[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch (_error) {
      return utf8Match[1];
    }
  }

  const asciiMatch = disposition.match(/filename="?([^"]+)"?/i);
  return asciiMatch && asciiMatch[1] ? asciiMatch[1] : null;
}

async function triggerDownload(blob, filename) {
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = filename || "video.mp4";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
}

async function downloadViaDesktop(url) {
  const result = await window.videoDownloader.downloadVideo(url);

  if (result?.cancelled) {
    setStatus("Download cancelled.", "neutral");
    return;
  }

  if (!result?.ok) {
    throw new Error(result?.error || "Download failed.");
  }

  setStatus(`Saved to: ${result.filePath}`, "success");
}

async function downloadViaWeb(url) {
  const response = await fetch("/api/download", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url })
  });

  if (!response.ok) {
    let message = "Download failed.";
    try {
      const errorJson = await response.json();
      if (typeof errorJson.error === "string" && errorJson.error.trim()) {
        message = errorJson.error.trim();
      }
    } catch (_error) {
      // Fallback message already set.
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition");
  const filename = parseFilenameFromDisposition(disposition) || "video.mp4";
  await triggerDownload(blob, filename);
  setStatus("Download complete.", "success");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const url = urlInput.value.trim();
  if (!url) {
    setStatus("Please enter a URL first.", "error");
    return;
  }

  downloadBtn.disabled = true;
  const originalText = downloadBtn.textContent;
  downloadBtn.textContent = "Preparing...";
  setStatus("Starting download. This can take a minute.", "neutral");

  try {
    if (hasDesktopApi) {
      await downloadViaDesktop(url);
    } else {
      await downloadViaWeb(url);
    }
  } catch (error) {
    setStatus(error.message || "Download failed.", "error");
  } finally {
    downloadBtn.disabled = false;
    downloadBtn.textContent = originalText;
  }
});
