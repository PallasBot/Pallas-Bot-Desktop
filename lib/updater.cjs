"use strict";

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const NUMERIC_IDENTIFIER = /^\d+$/;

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

function isReleaseUrl(url) {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  try {
    const parsed = new URL(url);
    const { hostname } = parsed;
    const loopback = hostname === "localhost" || hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    return parsed.protocol === "https:" || loopback;
  } catch {
    return false;
  }
}

function selectLatestRelease(releases, currentVersion) {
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
  return { hasUpdate: true, version: tag.replace(/^v/, "").split("+", 1)[0], tag, url };
}

async function checkForDesktopUpdate(options) {
  try {
    const {
      currentVersion,
      repo = "PallasBot/Pallas-Bot-Desktop",
      apiBase = "https://api.github.com",
      fetchImpl = globalThis.fetch,
      timeoutMs = 10000,
    } = options ?? {};
    const response = await fetchImpl(`${apiBase}/repos/${repo}/releases?per_page=10`, {
      headers: { "User-Agent": "Pallas-Bot-Desktop", Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return selectLatestRelease(await response.json(), currentVersion);
  } catch {
    return { hasUpdate: false };
  }
  return { hasUpdate: false };
}

module.exports = { parseSemver, compareSemver, selectLatestRelease, checkForDesktopUpdate };
