import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";

const SIGNING_FINGERPRINT = "98BCF336A3BE53B734E967C52E5BF49BD940F624";
const state = {};

// Native package fixtures model Linux execute permissions, which Windows filesystems do not preserve.
const linuxNativeFilesystemTest = process.platform === "win32" ? test.skip : test;

function resetState() {
  Object.assign(state, {
    format: "deb",
    spawnCalls: [],
    spawnFailure: undefined,
    spawnFailureStdout: "",
    spawnFailureStderr: "simulated command failure",
    spawnErrorCommand: undefined,
    closeAfterSpawnError: false,
    closeBeforeSpawnError: false,
    abortBeforeSpawnReturn: undefined,
    commandOutput: undefined,
    abortImmediatelyOnCommand: false,
    rpmConverterCode: 0,
    rpmExtractorCode: 0,
    rpmConverterError: "",
    rpmExtractorError: "",
    fingerprint: SIGNING_FINGERPRINT,
    validSignature: true,
    abortController: undefined,
    abortOnCommand: undefined,
    abortOnDelay: false,
    processKillMode: undefined,
    processKillSignalError: undefined,
    processKillErrorCode: undefined,
    processKillUnexpectedSignal: undefined,
    processKillReturnsAfterSignal: false,
    markerAfterSignal: undefined,
    processStopsAt: undefined,
    launchError: undefined,
    launchExit: undefined,
    childKillError: undefined,
    extractLayout: "opt",
    healthStatus: 200,
    healthBody: "ok",
    healthError: undefined,
    healthTimeout: false,
    writeCertificate: true,
    processId: 43210,
    marker: "start-1",
    processRunning: true,
    exitOnTerm: true,
    exitOnKill: true,
    kills: [],
    fakeTime: 1_000_000,
    nativePort: 34567,
    nativeAddressKind: "object",
    nativeCloseError: undefined,
    yieldOnDelay: false,
  });
}

function errorWithCode(message, code) {
  return Object.assign(new Error(message), { code });
}

function fakeSpawn(command, args, options = {}) {
  state.spawnCalls.push({ command, args, options });
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.pid = path.basename(command) === "aws-emulator" ? state.processId : undefined;
  child.unref = () => { state.unref = true; };
  child.kill = (signal) => {
    state.kills.push(signal);
    if (state.childKillError) throw state.childKillError;
    if (signal === "SIGTERM" && state.exitOnTerm || signal === "SIGKILL" && state.exitOnKill) {
      child.exitCode = 0;
      child.signalCode = signal;
      queueMicrotask(() => child.emit("exit", 0, null));
    }
    return true;
  };

  if (state.abortBeforeSpawnReturn === command) {
    state.abortBeforeSpawnReturn = undefined;
    state.abortController.abort();
  }

  if (command === "rpm2cpio") {
    child.stderr.on("data", () => {});
    setImmediate(() => {
      if (state.spawnErrorCommand === command) {
        child.emit("error", new Error("simulated spawn error"));
        return;
      }
      if (state.abortOnCommand === command) state.abortController.abort();
      if (state.rpmConverterError) child.stderr.write(state.rpmConverterError);
      child.stderr.end();
      child.stdout.end("cpio archive");
      child.emit("close", state.rpmConverterCode);
    });
    return child;
  }
  if (command === "cpio") {
    child.stdin = new PassThrough();
    const executable = path.join(options.cwd, state.extractLayout === "usr" ? "usr/bin/aws-emulator" : "opt/aws-emulator/bin/aws-emulator");
    if (state.extractLayout !== "missing") {
      mkdirSync(path.dirname(executable), { recursive: true });
      writeFileSync(executable, "#!/bin/sh\nexit 0\n");
      if (state.extractLayout !== "non-executable") chmodSync(executable, 0o700);
    }
    child.stdin.once("finish", () => setImmediate(() => {
      if (state.spawnErrorCommand === command) {
        child.emit("error", new Error("simulated spawn error"));
        return;
      }
      if (state.rpmExtractorError) child.stderr.write(state.rpmExtractorError);
      child.stderr.end();
      child.emit("close", state.rpmExtractorCode);
    }));
    return child;
  }

  queueMicrotask(() => {
    let stdout = "";
    let stderr = "";
    let code = 0;
    if (state.spawnFailure === command) {
      stdout = state.spawnFailureStdout;
      stderr = state.spawnFailureStderr;
      code = 1;
    } else if (state.commandOutput?.command === command && state.commandOutput.matches(args)) {
      stdout = state.commandOutput.stdout;
    } else if (command === "gpg" && args.includes("--fingerprint")) {
      stdout = ["fpr", ...Array(8).fill(""), state.fingerprint, ""].join(":");
    } else if (command === "gpg" && args.includes("--verify")) {
      stdout = state.validSignature
        ? `[GNUPG:] VALIDSIG ${SIGNING_FINGERPRINT} 20261129 0 4 0 1 10 00 ${SIGNING_FINGERPRINT}`
        : "[GNUPG:] GOODSIG 0000000000000000000000000000000000000000 invalid";
    } else if (command === "dpkg-deb") {
      const root = args.at(-1);
      const executable = path.join(root, state.extractLayout === "usr" ? "usr/bin/aws-emulator" : "opt/aws-emulator/bin/aws-emulator");
      if (state.extractLayout !== "missing") {
        mkdirSync(path.dirname(executable), { recursive: true });
        writeFileSync(executable, "#!/bin/sh\nexit 0\n");
        if (state.extractLayout !== "non-executable") chmodSync(executable, 0o700);
      }
    } else if (path.basename(command) === "aws-emulator" && state.writeCertificate) {
      const port = args[args.indexOf("-p") + 1];
      const stateDirectory = path.dirname(path.dirname(options.cwd));
      const certificateDirectory = path.join(stateDirectory, String(port));
      mkdirSync(certificateDirectory, { recursive: true });
      writeFileSync(path.join(certificateDirectory, "ca.pem"), "test certificate");
    }
    if (state.spawnErrorCommand === command) {
      if (state.closeBeforeSpawnError) {
        child.stdout.end(stdout);
        child.stderr.end(stderr);
        child.emit("close", code);
        child.emit("error", new Error("simulated spawn error"));
      } else {
        child.emit("error", new Error("simulated spawn error"));
        if (state.closeAfterSpawnError) child.emit("close", code);
      }
      return;
    }
    if (state.abortOnCommand === command) {
      if (state.abortImmediatelyOnCommand) state.abortController.abort();
      else setImmediate(() => state.abortController.abort());
    }
    if (path.basename(command) === "aws-emulator" && state.launchError) {
      setImmediate(() => child.emit("error", new Error("simulated emulator launch failure")));
    }
    if (path.basename(command) === "aws-emulator" && state.launchExit) {
      setImmediate(() => {
        child.exitCode = state.launchExit.code;
        child.signalCode = state.launchExit.signal;
        child.emit("exit", state.launchExit.code, state.launchExit.signal);
      });
    }
    child.stdout.end(stdout);
    child.stderr.end(stderr);
    child.emit("close", code);
  });
  return child;
}

mock.module("../dist/emulator-backend.js", {
  namedExports: { getNativePackageFormat: () => state.format },
});
mock.module("../dist/session-store.js", {
  namedExports: { getProcessStartMarker: () => state.marker },
});
mock.module("../dist/docker.js", {
  namedExports: {
    docker: async () => "",
    isMissingDockerResource: () => false,
    throwIfAborted(signal) {
      if (signal?.aborted) {
        if (signal.reason instanceof Error) throw signal.reason;
        const error = new Error("The operation was aborted.");
        error.name = "AbortError";
        throw error;
      }
    },
  },
});
mock.module("../dist/container-lifecycle.js", {
  namedExports: {
    createRetryableStop: (stop) => {
      let pending;
      return () => pending ??= Promise.resolve().then(stop).catch((error) => {
        pending = undefined;
        throw error;
      });
    },
  },
});
mock.module("node:child_process", { namedExports: { spawn: fakeSpawn } });
mock.module("node:net", {
  namedExports: {
    createServer: () => ({
      once() { return this; },
      listen(_port, _host, callback) { callback(); },
      address() {
        if (state.nativeAddressKind === "string") return "local";
        if (state.nativeAddressKind === "null") return null;
        return { port: state.nativePort };
      },
      close(callback) { callback(state.nativeCloseError); },
    }),
  },
});
mock.module("node:timers/promises", {
  namedExports: {
    setTimeout: async (milliseconds) => {
      state.fakeTime += milliseconds;
      if (state.processStopsAt !== undefined && state.fakeTime >= state.processStopsAt) state.processRunning = false;
      if (state.abortOnDelay) state.abortController.abort();
      if (state.yieldOnDelay) await new Promise((resolve) => setImmediate(resolve));
      if (state.abortController?.signal.aborted) {
        const error = new Error("The operation was aborted.");
        error.name = "AbortError";
        throw error;
      }
    },
  },
});
mock.module("node:https", {
  defaultExport: {
    get: (_options, callback) => {
      const request = new EventEmitter();
      request.destroy = () => request.emit("error", new Error("request destroyed"));
      queueMicrotask(() => {
        if (state.healthTimeout) {
          request.emit("timeout");
          return;
        }
        if (state.healthError) {
          request.emit("error", state.healthError);
          return;
        }
        const response = new EventEmitter();
        response.statusCode = state.healthStatus;
        response.setEncoding = () => {};
        callback(response);
        response.emit("data", state.healthBody);
        response.emit("end");
      });
      return request;
    },
  },
});

const {
  ensureNativeEmulator,
  isNativeProcessRunning,
  packageArchitecture,
  removeNativeRuntimeHome,
  startNativeEmulator,
  stopNativeProcess,
} = await import("../dist/native-emulator.js");

function temporaryDirectory(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "awesome-emulator-native-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function seedCache(cacheDirectory, version = "1.2.3") {
  const architecture = process.arch === "arm64" ? "arm64" : "amd64";
  const root = path.join(cacheDirectory, "packages", version, `deb-${architecture}`);
  const executable = path.join(root, "root", "bin", "aws-emulator");
  mkdirSync(path.dirname(executable), { recursive: true });
  writeFileSync(executable, "#!/bin/sh\nexit 0\n");
  chmodSync(executable, 0o700);
  writeFileSync(path.join(root, "cache.json"), JSON.stringify({
    version,
    architecture,
    fingerprint: SIGNING_FINGERPRINT,
    executable: "bin/aws-emulator",
  }));
  return executable;
}

test.beforeEach(() => {
  resetState();
  state.originalCache = process.env.AWS_EMULATOR_CACHE_DIR;
  state.originalFetch = globalThis.fetch;
  state.originalDateNow = Date.now;
  state.originalProcessKill = process.kill;
  Date.now = () => state.fakeTime;
  process.kill = (pid, signal) => {
    if (signal === 0) {
      if (state.processKillErrorCode) throw errorWithCode("simulated process query failure", state.processKillErrorCode);
      if (state.processKillMode === "eperm") throw errorWithCode("permission denied", "EPERM");
      if (!state.processRunning) throw errorWithCode("process is gone", "ESRCH");
      return true;
    }
    if (signal === state.processKillUnexpectedSignal) throw errorWithCode("unexpected signal error", "EACCES");
    if (signal === state.processKillSignalError) {
      if (state.processKillSignalError === "SIGTERM" || state.processKillSignalError === "SIGKILL") {
        throw errorWithCode("process exited during signal delivery", "ESRCH");
      }
      throw new Error("unexpected kill failure");
    }
    state.kills.push(signal);
    if (signal === state.markerAfterSignal?.signal) state.marker = state.markerAfterSignal.marker;
    if (signal === "SIGTERM" && state.exitOnTerm || signal === "SIGKILL" && state.exitOnKill) state.processRunning = false;
    if (state.processKillReturnsAfterSignal) return true;
    if (!state.processRunning) throw errorWithCode("process is gone", "ESRCH");
    return true;
  };
});

test("maps supported CPU architectures to package names and rejects unknown ones", () => {
  assert.deepEqual(packageArchitecture("x64"), { deb: "amd64", rpm: "x86_64" });
  assert.deepEqual(packageArchitecture("arm64"), { deb: "arm64", rpm: "aarch64" });
  assert.throws(() => packageArchitecture("s390x"), /not available for this architecture/);
});

test.afterEach(() => {
  if (state.originalCache === undefined) delete process.env.AWS_EMULATOR_CACHE_DIR;
  else process.env.AWS_EMULATOR_CACHE_DIR = state.originalCache;
  globalThis.fetch = state.originalFetch;
  Date.now = state.originalDateNow;
  process.kill = state.originalProcessKill;
});

linuxNativeFilesystemTest("downloads, verifies, extracts, caches, and reuses a native package", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  globalThis.fetch = async () => new Response("signed package asset");

  const executable = await ensureNativeEmulator("1.2.3");
  assert.match(executable, /opt\/aws-emulator\/bin\/aws-emulator$/);
  assert.equal(state.spawnCalls.filter(({ command }) => command === "gpg").length, 3);
  assert.equal(state.spawnCalls.filter(({ command }) => command === "dpkg-deb").length, 1);
  const fetched = [];
  globalThis.fetch = async (url) => { fetched.push(url); return new Response("unused"); };
  assert.equal(await ensureNativeEmulator("1.2.3"), executable);
  assert.deepEqual(fetched, []);
});

linuxNativeFilesystemTest("rebuilds a cache with mismatched metadata and removes failed staging data", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  const architecture = process.arch === "arm64" ? "arm64" : "amd64";
  const cacheRoot = path.join(cache, "packages", "1.2.3", `deb-${architecture}`);
  mkdirSync(cacheRoot, { recursive: true });
  writeFileSync(path.join(cacheRoot, "cache.json"), JSON.stringify({ version: "other", executable: "../../outside" }));
  globalThis.fetch = async () => new Response("signed package asset");
  state.spawnFailure = "gpg";
  await assert.rejects(ensureNativeEmulator("1.2.3"), /gpg .* failed: simulated command failure/);
  assert.equal(existsSync(cacheRoot), false);
  assert.equal(existsSync(path.join(cache, "packages", "1.2.3", `deb-${architecture}.lock`)), false);
});

linuxNativeFilesystemTest("rejects unsafe cache manifests and rebuilds caches with invalid executables", async (t) => {
  const invalidations = [
    (manifest) => { manifest.version = "another-version"; },
    (manifest) => { manifest.architecture = "another-architecture"; },
    (manifest) => { manifest.fingerprint = "untrusted-fingerprint"; },
    (manifest, executable) => { manifest.executable = path.resolve(executable); },
    (manifest) => { manifest.executable = "../outside/aws-emulator"; },
    (manifest) => { manifest.executable = "."; },
    (manifest, executable, cache) => {
      const outside = path.join(cache, "outside-emulator");
      writeFileSync(outside, "#!/bin/sh\nexit 0\n");
      chmodSync(outside, 0o700);
      rmSync(executable);
      symlinkSync(outside, executable);
    },
    (manifest, _executable, cache) => {
      const noExecute = path.join(cache, "root", "not-executable");
      writeFileSync(noExecute, "#!/bin/sh\nexit 0\n", { mode: 0o600 });
      manifest.executable = "not-executable";
    },
  ];

  globalThis.fetch = async () => new Response("signed package asset");
  for (const [index, invalidate] of invalidations.entries()) {
    const cache = temporaryDirectory(t);
    process.env.AWS_EMULATOR_CACHE_DIR = cache;
    const version = `1.2.${10 + index}`;
    const executable = seedCache(cache, version);
    const cacheDirectory = path.dirname(path.dirname(path.dirname(executable)));
    const manifestFile = path.join(cacheDirectory, "cache.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    invalidate(manifest, executable, cacheDirectory);
    writeFileSync(manifestFile, JSON.stringify(manifest));

    assert.match(await ensureNativeEmulator(version), /aws-emulator$/);
  }
});

linuxNativeFilesystemTest("captures large command output, uses stdout diagnostics, and handles spawn errors and aborts", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  globalThis.fetch = async () => new Response("signed package asset");

  state.commandOutput = {
    command: "gpg",
    matches: (args) => args.includes("--fingerprint"),
    stdout: "fpr:" + ":".repeat(8) + "\n" + "x".repeat(1_000_010),
  };
  await assert.rejects(ensureNativeEmulator("1.3.1"), /fingerprint did not match/);

  state.commandOutput = undefined;
  state.spawnFailure = "gpg";
  state.spawnFailureStdout = "diagnostic from stdout";
  state.spawnFailureStderr = "";
  await assert.rejects(ensureNativeEmulator("1.3.2"), /failed: diagnostic from stdout/);

  state.spawnFailureStdout = "";
  await assert.rejects(ensureNativeEmulator("1.3.3"), /gpg .* failed\./);

  state.spawnFailure = undefined;
  state.spawnErrorCommand = "gpg";
  state.closeAfterSpawnError = true;
  await assert.rejects(ensureNativeEmulator("1.3.4"), /simulated spawn error/);

  state.spawnErrorCommand = undefined;
  const controller = new AbortController();
  state.abortController = controller;
  state.abortOnCommand = "gpg";
  state.abortImmediatelyOnCommand = true;
  await assert.rejects(ensureNativeEmulator("1.3.5", controller.signal), { name: "AbortError" });

  state.abortOnCommand = undefined;
  const successfulController = new AbortController();
  assert.match(await ensureNativeEmulator("1.3.6", successfulController.signal), /aws-emulator$/);

  state.spawnErrorCommand = "gpg";
  state.closeBeforeSpawnError = true;
  assert.match(await ensureNativeEmulator("1.3.7"), /aws-emulator$/);

  state.spawnErrorCommand = undefined;
  state.closeBeforeSpawnError = false;
  const raceController = new AbortController();
  state.abortController = raceController;
  state.abortBeforeSpawnReturn = "gpg";
  await assert.rejects(ensureNativeEmulator("1.3.8", raceController.signal), { name: "AbortError" });
});

linuxNativeFilesystemTest("rejects unavailable assets, untrusted keys, invalid signatures, and packages without an executable", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await assert.rejects(ensureNativeEmulator("1.2.3"), /Could not download AWS Emulator package asset \(503\)/);
  globalThis.fetch = async () => new Response(null);
  await assert.rejects(ensureNativeEmulator("1.2.3"), /Could not download AWS Emulator package asset \(200\)/);

  globalThis.fetch = async () => new Response("signed package asset");
  state.fingerprint = "untrusted-key";
  await assert.rejects(ensureNativeEmulator("1.2.3"), /fingerprint did not match/);
  state.fingerprint = SIGNING_FINGERPRINT;
  state.validSignature = false;
  await assert.rejects(ensureNativeEmulator("1.2.3"), /package signature was not made/);
  state.validSignature = true;
  state.extractLayout = "missing";
  await assert.rejects(ensureNativeEmulator("1.2.3"), /did not contain a runnable aws-emulator command/);
  state.extractLayout = "non-executable";
  await assert.rejects(ensureNativeEmulator("1.2.3"), /did not contain a runnable aws-emulator command/);
  state.extractLayout = "usr";
  assert.match(await ensureNativeEmulator("1.2.3"), /usr\/bin\/aws-emulator$/);
});

linuxNativeFilesystemTest("uses the XDG cache fallback and removes stale preparation locks and staging directories", async (t) => {
  const cacheHome = temporaryDirectory(t);
  const originalXdg = process.env.XDG_CACHE_HOME;
  delete process.env.AWS_EMULATOR_CACHE_DIR;
  process.env.XDG_CACHE_HOME = cacheHome;
  t.after(() => {
    if (originalXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = originalXdg;
  });
  const cache = path.join(cacheHome, "awesome-emulator-cli");
  seedCache(cache);
  assert.match(await ensureNativeEmulator("1.2.3"), /root\/bin\/aws-emulator$/);

  process.env.AWS_EMULATOR_CACHE_DIR = temporaryDirectory(t);
  const parent = path.join(process.env.AWS_EMULATOR_CACHE_DIR, "packages", "1.2.3");
  const packageArchitecture = process.arch === "arm64" ? "arm64" : "amd64";
  mkdirSync(path.join(parent, `.deb-${packageArchitecture}-abandoned`), { recursive: true });
  writeFileSync(path.join(parent, `deb-${packageArchitecture}.lock`), JSON.stringify({ pid: 2_000_000_000, token: "stale" }));
  state.processRunning = false;
  globalThis.fetch = async () => new Response("signed package asset");
  await ensureNativeEmulator("1.2.3");
  assert.equal(existsSync(path.join(parent, `.deb-${packageArchitecture}-abandoned`)), false);
  assert.equal(existsSync(path.join(parent, `deb-${packageArchitecture}.lock`)), false);

  process.env.AWS_EMULATOR_CACHE_DIR = temporaryDirectory(t);
  const activeParent = path.join(process.env.AWS_EMULATOR_CACHE_DIR, "packages", "1.2.3");
  mkdirSync(activeParent, { recursive: true });
  writeFileSync(path.join(activeParent, `deb-${packageArchitecture}.lock`), JSON.stringify({ pid: 4321, token: "active" }));
  state.processKillMode = "eperm";
  const controller = new AbortController();
  state.abortController = controller;
  state.abortOnDelay = true;
  await assert.rejects(ensureNativeEmulator("1.2.3", controller.signal), { name: "AbortError" });
  assert.equal(existsSync(path.join(activeParent, `deb-${packageArchitecture}.lock`)), true);
});

linuxNativeFilesystemTest("recovers invalid, expired, and unreadable cache locks", async (t) => {
  const packageArchitecture = process.arch === "arm64" ? "arm64" : "amd64";
  globalThis.fetch = async () => new Response("signed package asset");

  for (const [index, pid] of ["not-a-pid", -1].entries()) {
    const cache = temporaryDirectory(t);
    process.env.AWS_EMULATOR_CACHE_DIR = cache;
    const parent = path.join(cache, "packages", `1.4.${index}`);
    mkdirSync(parent, { recursive: true });
    const lockFile = path.join(parent, `deb-${packageArchitecture}.lock`);
    writeFileSync(lockFile, JSON.stringify({ pid }));
    await ensureNativeEmulator(`1.4.${index}`);
    assert.equal(existsSync(lockFile), false);
  }

  const expiredCache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = expiredCache;
  const expiredParent = path.join(expiredCache, "packages", "1.4.2");
  mkdirSync(expiredParent, { recursive: true });
  const expiredLock = path.join(expiredParent, `deb-${packageArchitecture}.lock`);
  writeFileSync(expiredLock, JSON.stringify({ pid: 4321 }));
  utimesSync(expiredLock, new Date(0), new Date(0));
  state.processRunning = true;
  Date.now = () => 5_000_000;
  await ensureNativeEmulator("1.4.2");
  assert.equal(existsSync(expiredLock), false);

  const unreadableCache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = unreadableCache;
  const unreadableParent = path.join(unreadableCache, "packages", "1.4.3");
  mkdirSync(unreadableParent, { recursive: true });
  writeFileSync(path.join(unreadableParent, `deb-${packageArchitecture}.lock`), "not-json");
  const controller = new AbortController();
  state.abortController = controller;
  state.abortOnDelay = true;
  await assert.rejects(ensureNativeEmulator("1.4.3", controller.signal), { name: "AbortError" });
});

linuxNativeFilesystemTest("supports RPM extraction and reports converter and extractor failures", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  state.format = "rpm";
  globalThis.fetch = async () => new Response("signed package asset");
  const executable = await ensureNativeEmulator("1.2.3");
  assert.match(executable, /opt\/aws-emulator\/bin\/aws-emulator$/);
  assert.ok(state.spawnCalls.some(({ command }) => command === "rpm2cpio"));
  assert.ok(state.spawnCalls.some(({ command }) => command === "cpio"));

  state.rpmExtractorCode = 2;
  state.rpmExtractorError = "archive rejected";
  await assert.rejects(ensureNativeEmulator("1.2.4"), /Could not extract the AWS Emulator RPM package: archive rejected/);
  state.rpmExtractorCode = 0;
  state.rpmExtractorError = "";
  state.rpmConverterCode = 2;
  state.rpmConverterError = "converter rejected";
  await assert.rejects(ensureNativeEmulator("1.2.5"), /Could not extract the AWS Emulator RPM package: converter rejected/);

  state.rpmConverterCode = 0;
  state.rpmConverterError = "";
  state.rpmExtractorCode = 0;
  state.rpmExtractorError = "";
  state.rpmConverterCode = 1;
  await assert.rejects(ensureNativeEmulator("1.2.7"), /Could not extract the AWS Emulator RPM package\./);
  state.rpmConverterCode = 0;

  const controller = new AbortController();
  state.abortController = controller;
  state.abortOnCommand = "rpm2cpio";
  state.abortImmediatelyOnCommand = true;
  await assert.rejects(ensureNativeEmulator("1.2.6", controller.signal), { name: "AbortError" });
  assert.ok(state.kills.includes("SIGTERM"));
});

test("honors cancellation and missing package tools before downloading", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  globalThis.fetch = async () => { throw new Error("network should not be used"); };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(ensureNativeEmulator("1.2.3", controller.signal), { name: "AbortError" });
  process.env.AWS_EMULATOR_CACHE_DIR = "  ";
  await assert.rejects(ensureNativeEmulator("1.2.3"), /cache directory must not be empty/);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  state.format = undefined;
  await assert.rejects(ensureNativeEmulator("1.2.3"), /needs dpkg-deb/);
  assert.equal(state.spawnCalls.length, 0);
});

linuxNativeFilesystemTest("starts a native process, reports its identity, and removes its isolated runtime home", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  seedCache(cache);
  const stateDirectory = temporaryDirectory(t);
  const spawned = [];
  const emulator = await startNativeEmulator({
    version: "1.2.3",
    port: 12345,
    telemetry: "off",
    startupTimeoutMs: 1000,
    stateDirectory,
    persistent: true,
    onSpawn: async (details) => spawned.push(details),
  }, stateDirectory);

  assert.equal(emulator.processId, 43210);
  assert.equal(emulator.port, 12345);
  assert.match(state.spawnCalls.at(-1).command, /root\/bin\/aws-emulator$/);
  assert.equal(state.spawnCalls.at(-1).options.detached, true);
  assert.equal(state.unref, true);
  assert.deepEqual(spawned, [{
    processId: 43210,
    processStartMarker: "start-1",
    port: 12345,
    runtimeHome: emulator.runtimeHome,
  }]);
  const originalTimeout = globalThis.setTimeout;
  state.exitOnTerm = false;
  state.exitOnKill = true;
  globalThis.setTimeout = (callback) => { queueMicrotask(callback); return 0; };
  try {
    await emulator.stop();
    assert.deepEqual(state.kills.slice(-2), ["SIGTERM", "SIGKILL"]);
  } finally {
    globalThis.setTimeout = originalTimeout;
  }
  const sibling = path.join(stateDirectory, ".awesome-emulator-cli-native", "sibling");
  mkdirSync(sibling, { recursive: true });
  assert.equal(existsSync(emulator.runtimeHome), false);
  assert.equal(existsSync(path.dirname(emulator.runtimeHome)), true);
  rmSync(sibling, { recursive: true });
  await emulator.stop();
});

linuxNativeFilesystemTest("cleans runtime state after startup failures and refuses unsafe runtime paths", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  seedCache(cache);
  const stateDirectory = temporaryDirectory(t);
  state.processId = undefined;
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12345, telemetry: "on", startupTimeoutMs: 10, stateDirectory,
  }, stateDirectory), /Could not identify the AWS Emulator process/);
  await assert.rejects(removeNativeRuntimeHome(stateDirectory, path.join(os.tmpdir(), "unrelated")), /outside the emulator state directory/);

  state.processId = 43210;
  state.writeCertificate = false;
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12346, telemetry: "on", startupTimeoutMs: 1, stateDirectory,
  }, stateDirectory), /did not become healthy within 1 ms/);

  state.writeCertificate = false;
  mkdirSync(path.join(stateDirectory, "12355", "ca.pem"), { recursive: true });
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12355, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
  }, stateDirectory), (error) => error.code === "EISDIR");

  state.processId = 43210;
  state.marker = undefined;
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12356, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
  }, stateDirectory), /Could not identify the AWS Emulator process/);
});

linuxNativeFilesystemTest("reserves a port when requested and handles health, spawn, exit, and abort failures", async (t) => {
  const cache = temporaryDirectory(t);
  process.env.AWS_EMULATOR_CACHE_DIR = cache;
  seedCache(cache);
  const stateDirectory = temporaryDirectory(t);
  const emulator = await startNativeEmulator({
    version: "1.2.3", port: 0, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
  }, stateDirectory);
  assert.ok(emulator.port > 0);
  await emulator.stop();

  for (const addressKind of ["null", "string"]) {
    state.nativeAddressKind = addressKind;
    await assert.rejects(startNativeEmulator({
      version: "1.2.3", port: 0, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
    }, stateDirectory), /Could not allocate a local AWS Emulator port/);
  }
  state.nativeAddressKind = "object";
  state.nativeCloseError = new Error("could not close probe server");
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 0, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
  }, stateDirectory), /could not close probe server/);
  state.nativeCloseError = undefined;

  for (const failure of [
    { healthStatus: 503 },
    { healthStatus: 200, healthBody: "not ready" },
    { healthError: new Error("connection refused") },
    { healthTimeout: true },
  ]) {
    Object.assign(state, { healthStatus: 200, healthBody: "ok", healthError: undefined, healthTimeout: false, ...failure });
    await assert.rejects(startNativeEmulator({
      version: "1.2.3", port: 12347, telemetry: "on", startupTimeoutMs: 1, stateDirectory,
    }, stateDirectory), /did not become healthy within 1 ms/);
  }

  state.healthStatus = 200;
  state.healthBody = "ok";
  state.healthError = undefined;
  state.healthTimeout = false;
  state.healthStatus = 503;
  state.yieldOnDelay = true;
  state.launchError = "enabled";
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12348, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
  }, stateDirectory), /Could not start AWS Emulator: simulated emulator launch failure/);
  state.launchError = undefined;
  state.launchExit = { code: 9, signal: null };
  state.healthStatus = 503;
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12349, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
    onSpawn: async () => new Promise((resolve) => setImmediate(resolve)),
  }, stateDirectory), /exited before becoming healthy \(code 9, signal null\)/);
  state.launchExit = undefined;
  state.launchExit = { code: null, signal: "SIGTERM" };
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12352, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
    onSpawn: async () => new Promise((resolve) => setImmediate(resolve)),
  }, stateDirectory), /exited before becoming healthy \(code null, signal SIGTERM\)/);
  state.launchExit = undefined;
  state.healthStatus = 200;
  state.yieldOnDelay = false;

  const controller = new AbortController();
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12350, telemetry: "on", startupTimeoutMs: 1000, stateDirectory,
    signal: controller.signal,
    onSpawn: async () => controller.abort(),
  }, stateDirectory), { name: "AbortError" });

  state.writeCertificate = false;
  state.childKillError = new Error("unable to stop child");
  await assert.rejects(startNativeEmulator({
    version: "1.2.3", port: 12351, telemetry: "on", startupTimeoutMs: 1, stateDirectory,
  }, stateDirectory), (error) => error instanceof AggregateError && /cleanup also failed/.test(error.message));
});

test("validates native process identity and uses SIGKILL only after graceful stop times out", async () => {
  state.processRunning = false;
  assert.equal(isNativeProcessRunning(55, "start-1"), false);
  state.processRunning = true;
  assert.equal(isNativeProcessRunning(55, "start-1"), true);
  state.processKillMode = "eperm";
  assert.equal(isNativeProcessRunning(55, "start-1"), true);
  state.processKillMode = undefined;
  state.marker = "reused-pid";
  assert.equal(isNativeProcessRunning(55, "start-1"), false);
  state.marker = undefined;
  assert.throws(() => isNativeProcessRunning(55, "start-1"), /Could not verify/);

  state.marker = "start-1";
  state.processRunning = false;
  await stopNativeProcess(55, "start-1");
  state.processRunning = true;
  state.marker = "reused-pid";
  await stopNativeProcess(55, "start-1");
  assert.deepEqual(state.kills, []);

  state.marker = "start-1";
  state.exitOnTerm = false;
  await stopNativeProcess(55, "start-1");
  assert.deepEqual(state.kills.slice(-2), ["SIGTERM", "SIGKILL"]);

  state.processRunning = true;
  state.processKillSignalError = "SIGTERM";
  await stopNativeProcess(55, "start-1");
  state.processKillSignalError = undefined;
  state.marker = undefined;
  await assert.rejects(stopNativeProcess(55, "start-1"), /Could not verify the AWS Emulator process/);
});

test("handles process-query errors and PID changes during native shutdown", async () => {
  state.processKillErrorCode = "EACCES";
  assert.throws(() => isNativeProcessRunning(55, "start-1"), /simulated process query failure/);
  state.processKillErrorCode = undefined;

  state.processKillUnexpectedSignal = "SIGTERM";
  await assert.rejects(stopNativeProcess(55, "start-1"), /unexpected signal error/);
  state.processKillUnexpectedSignal = undefined;

  state.exitOnTerm = false;
  state.processKillReturnsAfterSignal = true;
  state.markerAfterSignal = { signal: "SIGTERM", marker: "replacement-process" };
  state.marker = "start-1";
  await stopNativeProcess(55, "start-1");
  assert.deepEqual(state.kills, ["SIGTERM"]);

  state.markerAfterSignal = undefined;
  state.exitOnKill = true;
  state.marker = "start-1";
  await stopNativeProcess(55, "start-1");
  assert.deepEqual(state.kills.slice(-2), ["SIGTERM", "SIGKILL"]);

  state.exitOnTerm = false;
  state.exitOnKill = false;
  state.processRunning = true;
  await assert.rejects(stopNativeProcess(55, "start-1"), /did not stop after SIGTERM and SIGKILL/);

  state.processKillUnexpectedSignal = "SIGKILL";
  await assert.rejects(stopNativeProcess(55, "start-1"), /unexpected signal error/);
  state.processKillUnexpectedSignal = undefined;

  state.processRunning = true;
  state.processStopsAt = state.fakeTime + 10_000;
  await stopNativeProcess(55, "start-1");
  assert.equal(state.kills.at(-1), "SIGTERM");
});
