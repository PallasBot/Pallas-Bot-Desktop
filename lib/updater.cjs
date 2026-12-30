"use strict";

const path = require("node:path");

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NUMERIC_IDENTIFIER = /^\d+$/;
const TRUSTED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "codeload.github.com",
]);

function parseSemver(input) {
  const match = typeof input === "string" ? SEMVER.exec(input) : null;
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  if (prerelease?.split(".").some((part) => /^0\d+$/.test(part))) return null;
  const [majorNumber, minorNumber, patchNumber] = [major, minor, patch].map((part) => {
    const number = Number(part);
    return Number.isSafeInteger(number) ? number : BigInt(part);
  });
  return { major: majorNumber, minor: minorNumber, patch: patchNumber, prerelease: prerelease ?? null };
}

function compareSemver(a, b) {
  for (const field of ["major", "minor", "patch"]) {
    if (a[field] < b[field]) return -1;
    if (a[field] > b[field]) return 1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;

  const left = a.prerelease.split(".");
  const right = b.prerelease.split(".");
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    if (left[i] === right[i]) continue;
    const leftNumeric = NUMERIC_IDENTIFIER.test(left[i]);
    const rightNumeric = NUMERIC_IDENTIFIER.test(right[i]);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (leftNumeric && left[i].length !== right[i].length) return left[i].length < right[i].length ? -1 : 1;
    return left[i] < right[i] ? -1 : 1;
  }
  return left.length < right.length ? -1 : 1;
}

function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

function isReleaseUrl(url) {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isTrustedDownloadUrl(url) {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (isLoopbackHost(host)) return parsed.protocol === "http:" || parsed.protocol === "https:";
    return parsed.protocol === "https:" && TRUSTED_DOWNLOAD_HOSTS.has(host);
  } catch {
    return false;
  }
}

function parseAssetDigest(asset) {
  const match = /^sha256:([0-9a-f]{64})$/i.exec(String(asset?.digest || "").trim());
  return match ? match[1].toLowerCase() : "";
}

function parseSha256Sums(text, assetName) {
  const target = path.basename(String(assetName || "")).toLowerCase();
  if (!target) return "";
  const clean = String(text || "").replace(/^\uFEFF/, "");
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!match) continue;
    const candidate = path.win32.basename(match[2].trim()).toLowerCase();
    if (candidate === target) return match[1].toLowerCase();
  }
  return "";
}

function matchDesktopAsset(release, { platform = process.platform, arch = process.arch, installMode = "none" } = {}) {
  if (platform !== "win32" || (installMode !== "nsis" && installMode !== "portable")) return null;
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  if (assets.length === 0) return null;
  const normalizedArch = arch === "amd64" ? "x64" : arch === "aarch64" ? "arm64" : String(arch || "x64");
  const escapedArch = normalizedArch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const prefix = installMode === "portable" ? "Pallas-Bot-Portable" : "Pallas-Bot-Setup";
  const pattern = new RegExp(`^${prefix}-.*-${escapedArch}\\.exe$`, "i");
  const target = assets.find((item) => pattern.test(String(item?.name || "")));
  if (!target || !isTrustedDownloadUrl(target.browser_download_url)) return null;
  const checksums = assets.find((item) => String(item?.name || "").toUpperCase() === "SHA256SUMS.TXT");
  const checksumsUrl = checksums && isTrustedDownloadUrl(checksums.browser_download_url)
    ? String(checksums.browser_download_url)
    : "";
  return {
    name: String(target.name),
    url: String(target.browser_download_url),
    sha256: parseAssetDigest(target),
    checksumsUrl,
    installMode,
  };
}

function selectLatestRelease(releases, currentVersion, assetOptions) {
  const current = parseSemver(currentVersion);
  if (!current || !Array.isArray(releases)) return { hasUpdate: false };

  let latest = null;
  let highest = current;
  for (const release of releases) {
    if (release?.draft === true || (!current.prerelease && release?.prerelease === true)) continue;
    const version = parseSemver(release?.tag_name);
    if (!version || (!current.prerelease && version.prerelease) || compareSemver(version, highest) <= 0) continue;
    latest = release;
    highest = version;
  }

  if (!latest || !isReleaseUrl(latest.html_url)) return { hasUpdate: false };
  const { tag_name: tag, html_url: url } = latest;
  const selected = { hasUpdate: true, version: tag.replace(/^v/, "").split("+", 1)[0], tag, url };
  if (assetOptions && typeof assetOptions === "object") {
    selected.asset = matchDesktopAsset(latest, assetOptions);
  }
  return selected;
}

function parseReleasesAtom(xmlText, { repo = "PallasBot/Pallas-Bot-Desktop", githubBase = "https://github.com" } = {}) {
  const entries = [];
  const seen = new Set();
  const base = String(githubBase || "https://github.com").replace(/\/+$/, "");
  const escapedRepo = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hrefRe = new RegExp(`href="([^"]*/${escapedRepo}/releases/tag/([^"/?#]+))"`, "gi");
  let match;
  while ((match = hrefRe.exec(String(xmlText || ""))) !== null) {
    const htmlUrl = match[1];
    let tag;
    try {
      tag = decodeURIComponent(match[2]);
    } catch {
      continue;
    }
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    const parsed = parseSemver(tag);
    if (!parsed) continue;
    entries.push({
      tag_name: tag,
      html_url: isReleaseUrl(htmlUrl) ? htmlUrl : `${base}/${repo}/releases/tag/${encodeURIComponent(tag)}`,
      prerelease: Boolean(parsed.prerelease),
      draft: false,
    });
  }
  return entries;
}

function buildFallbackAsset(tag, version, sha256, { repo, githubBase, platform, arch, installMode }) {
  if (platform !== "win32" || (installMode !== "nsis" && installMode !== "portable")) return null;
  const base = String(githubBase || "https://github.com").replace(/\/+$/, "");
  const normalizedArch = arch === "amd64" ? "x64" : arch === "aarch64" ? "arm64" : String(arch || "x64");
  const prefix = installMode === "portable" ? "Pallas-Bot-Portable" : "Pallas-Bot-Setup";
  const name = `${prefix}-${version}-${normalizedArch}.exe`;
  const url = `${base}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
  const checksumsUrl = `${base}/${repo}/releases/download/${encodeURIComponent(tag)}/SHA256SUMS.txt`;
  if (!isTrustedDownloadUrl(url) || !isTrustedDownloadUrl(checksumsUrl)) return null;
  return { name, url, sha256, checksumsUrl, installMode };
}

async function fallbackViaReleasesAtom({
  currentVersion,
  repo,
  githubBase,
  fetchImpl,
  timeoutMs,
  platform,
  arch,
  installMode,
}) {
  const base = String(githubBase || "https://github.com").replace(/\/+$/, "");
  const atomRes = await fetchImpl(`${base}/${repo}/releases.atom`, {
    headers: { "User-Agent": "Pallas-Bot-Desktop", Accept: "application/atom+xml, application/xml" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!atomRes?.ok) return { hasUpdate: false };
  const xml = typeof atomRes.text === "function"
    ? await atomRes.text()
    : await new Response(atomRes.body).text();
  const candidates = parseReleasesAtom(xml, { repo, githubBase: base });
  const selected = selectLatestRelease(candidates, currentVersion);
  if (!selected.hasUpdate) return { hasUpdate: false };

  if (!installMode || installMode === "none") {
    return selected;
  }

  // Confirm the tag actually has published release assets (SHA256SUMS.txt) rather than an unbuilt bare tag.
  const checksumsUrl = `${base}/${repo}/releases/download/${encodeURIComponent(selected.tag)}/SHA256SUMS.txt`;
  const sumsRes = await fetchImpl(checksumsUrl, {
    headers: { "User-Agent": "Pallas-Bot-Desktop" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!sumsRes?.ok) return { hasUpdate: false };
  const sumsText = typeof sumsRes.text === "function"
    ? await sumsRes.text()
    : await new Response(sumsRes.body).text();

  const normalizedArch = arch === "amd64" ? "x64" : arch === "aarch64" ? "arm64" : String(arch || "x64");
  const prefix = installMode === "portable" ? "Pallas-Bot-Portable" : "Pallas-Bot-Setup";
  const expectedName = `${prefix}-${selected.version}-${normalizedArch}.exe`;
  const sha256 = parseSha256Sums(sumsText, expectedName);
  selected.asset = sha256
    ? buildFallbackAsset(selected.tag, selected.version, sha256, {
        repo,
        githubBase: base,
        platform,
        arch,
        installMode,
      })
    : null;
  return selected;
}

async function checkForDesktopUpdate(options) {
  try {
    const {
      currentVersion,
      repo = "PallasBot/Pallas-Bot-Desktop",
      apiBase = "https://api.github.com",
      githubBase = "https://github.com",
      fetchImpl = globalThis.fetch,
      timeoutMs = 10000,
      platform,
      arch,
      installMode,
    } = options ?? {};
    const response = await fetchImpl(`${apiBase}/repos/${repo}/releases?per_page=10`, {
      headers: { "User-Agent": "Pallas-Bot-Desktop", Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      const assetOptions = installMode ? { platform, arch, installMode } : undefined;
      return selectLatestRelease(await response.json(), currentVersion, assetOptions);
    }
    if (response.status === 403 || response.status === 429) {
      return await fallbackViaReleasesAtom({
        currentVersion,
        repo,
        githubBase,
        fetchImpl,
        timeoutMs,
        platform,
        arch,
        installMode,
      });
    }
  } catch {
    return { hasUpdate: false };
  }
  return { hasUpdate: false };
}

module.exports = {
  parseSemver,
  compareSemver,
  isTrustedDownloadUrl,
  parseSha256Sums,
  parseReleasesAtom,
  matchDesktopAsset,
  selectLatestRelease,
  checkForDesktopUpdate,
};
