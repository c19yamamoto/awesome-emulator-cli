import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  getNativePackageFormat,
  getRuntimeGlibcVersion,
  nativeBackendUnavailableReasons,
  resolveEmulatorBackend,
} from "../dist/emulator-backend.js";

// Windows does not preserve POSIX execute bits for these Linux package-tool fixtures.
const linuxExecutableTest = process.platform === "win32" ? test.skip : test;

function makeTools(t, tools = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "awesome-emulator-tools-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, executable] of Object.entries(tools)) {
    const filename = path.join(directory, name);
    writeFileSync(filename, "#!/bin/sh\nexit 0\n");
    if (executable) chmodSync(filename, 0o700);
  }
  return directory;
}

linuxExecutableTest("selects deb or rpm tooling and ignores non-executable commands", (t) => {
  const empty = makeTools(t);
  assert.equal(getNativePackageFormat(empty), undefined);

  const rpmTools = makeTools(t, { "dpkg-deb": false, rpm2cpio: true, cpio: true });
  assert.equal(getNativePackageFormat(rpmTools), "rpm");
  const partialRpmTools = makeTools(t, { rpm2cpio: true });
  assert.equal(getNativePackageFormat(partialRpmTools), undefined);
  const debTools = makeTools(t, { "dpkg-deb": true, rpm2cpio: true, cpio: true });
  assert.equal(getNativePackageFormat(debTools), "deb");
});

test("explains unsupported hosts and each missing Linux prerequisite", (t) => {
  assert.deepEqual(nativeBackendUnavailableReasons({ platform: "darwin", architecture: "arm64", glibcVersion: "2.39" }), [
    "native execution is supported only on Linux",
  ]);
  assert.deepEqual(nativeBackendUnavailableReasons({ platform: "linux", architecture: "s390x", glibcVersion: "2.39" }), [
    "unsupported CPU architecture: s390x",
  ]);

  const empty = makeTools(t);
  assert.deepEqual(nativeBackendUnavailableReasons({ platform: "linux", architecture: "x64", glibcVersion: "2.16", path: empty }), [
    "AWS Emulator requires glibc 2.17 or later",
    "GnuPG (gpg) is required to verify the AWS package",
    "install dpkg-deb, or install both rpm2cpio and cpio, to extract the AWS package without root",
  ]);
  const validTools = makeTools(t, { gpg: true, "dpkg-deb": true });
  assert.deepEqual(nativeBackendUnavailableReasons({ platform: "linux", architecture: "arm64", glibcVersion: "2.17", path: validTools }), []);
  assert.deepEqual(nativeBackendUnavailableReasons({ platform: "linux", architecture: "arm64", glibcVersion: undefined, path: validTools }), [
    "AWS Emulator requires glibc 2.17 or later",
  ]);
});

test("defaults to Docker and resolves auto according to current host support", () => {
  assert.equal(resolveEmulatorBackend(undefined), "docker");
  assert.equal(resolveEmulatorBackend("docker"), "docker");
  assert.throws(() => resolveEmulatorBackend("unknown"), /Backend must be docker, native, auto/);
  const reasons = nativeBackendUnavailableReasons();
  assert.equal(resolveEmulatorBackend("auto"), reasons.length === 0 ? "native" : "docker");
  if (reasons.length > 0) assert.throws(() => resolveEmulatorBackend("native"), /Native AWS Emulator is unavailable/);
  else assert.equal(resolveEmulatorBackend("native"), "native");
});

test("reads the process report's glibc version only on Linux", () => {
  const version = getRuntimeGlibcVersion();
  if (process.platform === "linux") assert.ok(version === undefined || /^\d+(?:\.\d+)+$/.test(version));
  else assert.equal(version, undefined);
});
