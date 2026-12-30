"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const {
  parseSemver,
  compareSemver,
  isTrustedDownloadUrl,
  parseSha256Sums,
  matchDesktopAsset,
  selectLatestRelease,
  checkForDesktopUpdate,
} = require("../lib/updater.cjs");

function release(tag, options = {}) {
  return {
    tag_name: tag,
    html_url: `https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/${tag}`,
    prerelease: tag.includes("-"),
    ...options,
  };
}

test("parses SemVer with an optional v prefix and ignores build metadata", () => {
  assert.deepEqual(parseSemver("v0.1.0-beta.1+build.9"), {
    major: 0,
    minor: 1,
    patch: 0,
    prerelease: "beta.1",
  });
  assert.deepEqual(parseSemver("1.2.3"), { major: 1, minor: 2, patch: 3, prerelease: null });
  for (const input of [null, 1, "", "v1.2", "01.2.3", "1.2.3-01", "1.2.3-beta..1", "1.2.3+"]) {
    assert.equal(parseSemver(input), null, String(input));
  }
});

test("compares release numbers and SemVer prerelease identifiers", () => {
  const ordered = [
    "0.9.9", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta",
    "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.10", "1.0.0-rc.1",
    "1.0.0", "1.0.1", "1.1.0",
  ];
  for (let i = 1; i < ordered.length; i += 1) {
    const older = parseSemver(ordered[i - 1]);
    const newer = parseSemver(ordered[i]);
    assert.equal(compareSemver(older, newer), -1);
    assert.equal(compareSemver(newer, older), 1);
  }
  assert.equal(compareSemver(parseSemver("1.0.0+one"), parseSemver("1.0.0+two")), 0);
  assert.equal(compareSemver(parseSemver("9007199254740992.0.0"), parseSemver("9007199254740993.0.0")), -1);
});

test("selects the highest beta or stable update for a beta installation", () => {
  const beta = release("v0.1.0-beta.3");
  const stable = release("v0.1.0");
  const releases = [null, release("nightly"), release("v0.1.0-beta.2"), beta, release("v9.0.0", { draft: true })];
  assert.deepEqual(selectLatestRelease(releases, "0.1.0-beta.1"), {
    hasUpdate: true,
    version: "0.1.0-beta.3",
    tag: beta.tag_name,
    url: beta.html_url,
  });
  assert.equal(selectLatestRelease([stable, ...releases], "0.1.0-beta.1").tag, stable.tag_name);
  assert.equal(selectLatestRelease([release("v0.1.0+build.1")], "0.1.0-beta.1").version, "0.1.0");
});

test("stable installations ignore prereleases and releases at or below their version", () => {
  const releases = [
    release("v1.1.0-beta.1"),
    release("v1.1.0-beta.3", { prerelease: false }),
    release("v1.1.0", { prerelease: true }),
    release("v1.0.0"),
    release("v0.9.0"),
  ];
  assert.deepEqual(selectLatestRelease(releases, "1.0.0"), { hasUpdate: false });
  assert.equal(selectLatestRelease([...releases, release("v1.0.1")], "1.0.0").tag, "v1.0.1");
  assert.deepEqual(selectLatestRelease(releases, "invalid"), { hasUpdate: false });
});

test("only accepts HTTPS or loopback HTTP links on the selected release", () => {
  for (const html_url of [null, "https://", "http://example.com", "javascript:alert(1)", "http://localhost@example.com"]) {
    assert.deepEqual(selectLatestRelease([
      release("v1.0.1"),
      release("v1.0.2", { html_url }),
    ], "1.0.0"), { hasUpdate: false });
  }
  for (const html_url of ["http://localhost:3000/release", "http://127.0.0.2/release", "http://[::1]/release"]) {
    assert.equal(selectLatestRelease([release("v1.0.1", { html_url })], "1.0.0").url, html_url);
  }
});

test("requests GitHub releases with API headers and a timeout", async () => {
  const latest = release("v0.1.0-beta.2");
  const calls = [];
  const result = await checkForDesktopUpdate({
    currentVersion: "0.1.0-beta.1",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => [latest] };
    },
  });
  assert.equal(result.tag, latest.tag_name);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, "https://api.github.com/repos/PallasBot/Pallas-Bot-Desktop/releases?per_page=10");
  const headers = new Headers(options.headers);
  assert.ok(headers.get("User-Agent"));
  assert.equal(headers.get("Accept"), "application/vnd.github+json");
  assert.ok(options.signal instanceof AbortSignal);
});

test("silently ignores network, HTTP, JSON and payload failures", async () => {
  for (const fetchImpl of [
    async () => { throw new Error("network"); },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw new SyntaxError("invalid JSON"); } }),
    async () => ({ ok: true, json: async () => ({ message: "unexpected payload" }) }),
  ]) {
    assert.deepEqual(await checkForDesktopUpdate({ currentVersion: "1.0.0", fetchImpl }), { hasUpdate: false });
  }
});

test("aborts a timed-out release request and silently ignores it", async () => {
  let requestSignal;
  const result = await checkForDesktopUpdate({
    currentVersion: "1.0.0",
    timeoutMs: 10,
    fetchImpl: async (_url, { signal }) => {
      requestSignal = signal;
      await wait(500, undefined, { signal });
    },
  });
  assert.deepEqual(result, { hasUpdate: false });
  assert.equal(requestSignal.reason?.name, "TimeoutError");
});

test("matches Windows setup and portable assets with trusted URLs and SHA256SUMS parsing", () => {
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);
  const rel = release("v0.3.0", {
    assets: [
      {
        name: "Pallas-Bot-Setup-0.3.0-x64.exe",
        browser_download_url: "https://github.com/PallasBot/Pallas-Bot-Desktop/releases/download/v0.3.0/Pallas-Bot-Setup-0.3.0-x64.exe",
        digest: `sha256:${hashA}`,
      },
      {
        name: "Pallas-Bot-Portable-0.3.0-x64.exe",
        browser_download_url: "https://github.com/PallasBot/Pallas-Bot-Desktop/releases/download/v0.3.0/Pallas-Bot-Portable-0.3.0-x64.exe",
      },
      {
        name: "SHA256SUMS.txt",
        browser_download_url: "https://github.com/PallasBot/Pallas-Bot-Desktop/releases/download/v0.3.0/SHA256SUMS.txt",
      },
    ],
  });

  const nsis = selectLatestRelease([rel], "0.2.0", { platform: "win32", arch: "x64", installMode: "nsis" });
  assert.equal(nsis.asset.name, "Pallas-Bot-Setup-0.3.0-x64.exe");
  assert.equal(nsis.asset.sha256, hashA);
  assert.equal(nsis.asset.installMode, "nsis");

  const portable = matchDesktopAsset(rel, { platform: "win32", arch: "x64", installMode: "portable" });
  assert.equal(portable.name, "Pallas-Bot-Portable-0.3.0-x64.exe");
  assert.equal(portable.sha256, "");
  assert.ok(portable.checksumsUrl.endsWith("/SHA256SUMS.txt"));

  assert.equal(matchDesktopAsset(rel, { platform: "linux", arch: "x64", installMode: "nsis" }), null);

  const untrusted = release("v0.3.0", {
    assets: [
      {
        name: "Pallas-Bot-Setup-0.3.0-x64.exe",
        browser_download_url: "https://evil.example/Pallas-Bot-Setup-0.3.0-x64.exe",
        digest: `sha256:${hashA}`,
      },
    ],
  });
  assert.equal(matchDesktopAsset(untrusted, { platform: "win32", arch: "x64", installMode: "nsis" }), null);
  assert.equal(isTrustedDownloadUrl("https://objects.githubusercontent.com/file.exe"), true);
  assert.equal(isTrustedDownloadUrl("http://evil.example/file.exe"), false);

  const sumsText = `${hashA}  Pallas-Bot-Setup-0.3.0-x64.exe\r\n${hashB} *release\\Pallas-Bot-Portable-0.3.0-x64.exe\r\n`;
  assert.equal(parseSha256Sums(sumsText, "Pallas-Bot-Setup-0.3.0-x64.exe"), hashA);
  assert.equal(parseSha256Sums(sumsText, "Pallas-Bot-Portable-0.3.0-x64.exe"), hashB);
  assert.equal(parseSha256Sums(sumsText, "other.exe"), "");
});

test("falls back to releases.atom + SHA256SUMS.txt when GitHub API is rate limited (403/429)", async () => {
  const hash = "c".repeat(64);
  const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry><link rel="alternate" type="text/html" href="https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.3.0-beta.2"/></entry>
      <entry><link rel="alternate" type="text/html" href="https://github.com/PallasBot/Pallas-Bot-Desktop/releases/tag/v0.3.0-beta.1"/></entry>
    </feed>`;

  const update = await checkForDesktopUpdate({
    currentVersion: "0.3.0-beta.1",
    platform: "win32",
    arch: "x64",
    installMode: "nsis",
    fetchImpl: async (url) => {
      if (url.includes("api.github.com")) return { ok: false, status: 403 };
      if (url.endsWith("/releases.atom")) return { ok: true, status: 200, text: async () => atomXml };
      if (url.endsWith("/SHA256SUMS.txt")) {
        return { ok: true, status: 200, text: async () => `${hash}  Pallas-Bot-Setup-0.3.0-beta.2-x64.exe\n` };
      }
      return { ok: false, status: 404 };
    },
  });
  assert.equal(update.hasUpdate, true);
  assert.equal(update.tag, "v0.3.0-beta.2");
  assert.equal(update.asset.name, "Pallas-Bot-Setup-0.3.0-beta.2-x64.exe");
  assert.equal(update.asset.sha256, hash);

  // Bare tag without published SHA256SUMS.txt is ignored
  const unbuilt = await checkForDesktopUpdate({
    currentVersion: "0.3.0-beta.1",
    platform: "win32",
    arch: "x64",
    installMode: "nsis",
    fetchImpl: async (url) => {
      if (url.includes("api.github.com")) return { ok: false, status: 429 };
      if (url.endsWith("/releases.atom")) return { ok: true, status: 200, text: async () => atomXml };
      return { ok: false, status: 404 };
    },
  });
  assert.deepEqual(unbuilt, { hasUpdate: false });

  // Non-Windows / installMode=none still receives update notice without requiring Windows SHA256SUMS.txt
  const noticeOnly = await checkForDesktopUpdate({
    currentVersion: "0.3.0-beta.1",
    platform: "linux",
    arch: "x64",
    installMode: "none",
    fetchImpl: async (url) => {
      if (url.includes("api.github.com")) return { ok: false, status: 403 };
      if (url.endsWith("/releases.atom")) return { ok: true, status: 200, text: async () => atomXml };
      return { ok: false, status: 404 };
    },
  });
  assert.equal(noticeOnly.hasUpdate, true);
  assert.equal(noticeOnly.tag, "v0.3.0-beta.2");
});
