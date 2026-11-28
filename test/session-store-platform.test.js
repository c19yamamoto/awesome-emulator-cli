import assert from "node:assert/strict";
import { mkdirSync as realMkdirSync, writeFileSync as realWriteFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";

const state = { statContents: "", readError: undefined, spawnResult: { status: 0, stdout: " process start \n" }, calls: [] };
mock.module("node:fs", {
  namedExports: {
    readFileSync(filename) {
      state.calls.push(["readFileSync", filename]);
      if (state.readError) throw state.readError;
      return state.statContents;
    },
    mkdirSync: realMkdirSync,
    writeFileSync: realWriteFileSync,
  },
});
mock.module("node:child_process", {
  namedExports: {
    spawnSync(command, args, options) {
      state.calls.push(["spawnSync", command, args, options]);
      return state.spawnResult;
    },
  },
});

const { getProcessStartMarker, isSessionOwnerRunning, reserveSession } = await import("../dist/session-store.js");
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(platform) {
  Object.defineProperty(process, "platform", { ...originalPlatform, value: platform });
}

test.after(() => Object.defineProperty(process, "platform", originalPlatform));

test("reads Linux proc markers and falls back to ps when procfs is unavailable", () => {
  setPlatform("linux");
  const fields = Array.from({ length: 20 }, (_, index) => `field${index}`);
  fields[19] = "123456";
  state.statContents = `4321 (emulator process) ${fields.join(" ")}`;
  state.readError = undefined;
  state.calls.length = 0;
  assert.equal(getProcessStartMarker(4321), "linux:123456");
  assert.equal(state.calls.some(([kind]) => kind === "spawnSync"), false);

  state.statContents = "malformed stat row without a closing parenthesis";
  assert.equal(getProcessStartMarker(4321), "process start");
  assert.equal(state.calls.at(-1)[1], "ps");
  state.statContents = "4321 (short process name) S 1 2 3";
  assert.equal(getProcessStartMarker(4321), "process start");
  state.readError = Object.assign(new Error("procfs is restricted"), { code: "EACCES" });
  assert.equal(getProcessStartMarker(4321), "process start");
});

test("uses the platform process query and rejects missing or invalid markers", () => {
  state.calls.length = 0;
  for (const pid of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(getProcessStartMarker(pid), undefined);
  }
  assert.equal(state.calls.length, 0);

  setPlatform("win32");
  state.spawnResult = { status: 0, stdout: " 2026-11-29T01:02:03.0000000Z \n" };
  assert.equal(getProcessStartMarker(10), "2026-11-29T01:02:03.0000000Z");
  assert.equal(state.calls.at(-1)[1], "powershell.exe");

  setPlatform("darwin");
  state.spawnResult = { status: 0, stdout: "  " };
  assert.equal(getProcessStartMarker(10), undefined);
  state.spawnResult = { status: 1, stdout: "unavailable" };
  assert.equal(getProcessStartMarker(10), undefined);
  state.spawnResult = { status: null, stdout: "", error: new Error("spawn failed") };
  assert.equal(getProcessStartMarker(10), undefined);
});

test("uses Windows process guidance and skips POSIX permission changes", async (t) => {
  setPlatform("win32");
  const directory = await mkdtemp(path.join(os.tmpdir(), "awesome-emulator-windows-session-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const record = {
    schemaVersion: 1,
    name: "windows-tests",
    state: "starting",
    containerName: "awesome-emulator-cli-session-abcd1234-windows-tests",
    ownerPid: 123,
    ownerStartMarker: "owner-start",
  };
  assert.throws(() => isSessionOwnerRunning(record, () => undefined, () => true), /Windows PowerShell/);
  const filename = await reserveSession(directory, record.name, record.containerName, () => "owner-start");
  assert.equal(filename, path.join(directory, "sessions", "windows-tests.json"));
});
