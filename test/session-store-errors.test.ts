import assert from "node:assert/strict";
import { mock, test } from "node:test";

const state = { readError: undefined, writeError: undefined, unlinkError: undefined };
const rejectWith = (key) => async () => { throw state[key]; };

mock.module("node:fs/promises", {
  namedExports: {
    chmod: async () => {},
    mkdir: async () => {},
    readFile: rejectWith("readError"),
    rename: async () => {},
    unlink: rejectWith("unlinkError"),
    writeFile: rejectWith("writeError"),
  },
});

const { readSession, removeSession, reserveSession } = await import("../dist/session-store.js");

test("preserves session read failures other than missing metadata", async () => {
  state.readError = Object.assign(new Error("missing"), { code: "ENOENT" });
  await assert.rejects(readSession("/state", "error-tests"), /was not found/);

  state.readError = Object.assign(new Error("permission denied"), { code: "EACCES" });
  await assert.rejects(readSession("/state", "error-tests"), { code: "EACCES" });

  state.readError = new Error("generic read failure");
  await assert.rejects(readSession("/state", "error-tests"), /generic read failure/);

  state.readError = "non-error rejection";
  await assert.rejects(readSession("/state", "error-tests"), (error) => error === "non-error rejection");
});

test("distinguishes duplicate session writes from other failures", async () => {
  state.writeError = Object.assign(new Error("exists"), { code: "EEXIST" });
  await assert.rejects(
    reserveSession("/state", "error-tests", "awesome-emulator-cli-session-abcd1234-error-tests", () => "owner-start"),
    /already exists/,
  );

  state.writeError = Object.assign(new Error("permission denied"), { code: "EACCES" });
  await assert.rejects(
    reserveSession("/state", "error-tests", "awesome-emulator-cli-session-abcd1234-error-tests", () => "owner-start"),
    { code: "EACCES" },
  );

  state.writeError = new Error("generic write failure");
  await assert.rejects(
    reserveSession("/state", "error-tests", "awesome-emulator-cli-session-abcd1234-error-tests", () => "owner-start"),
    /generic write failure/,
  );

  state.writeError = "non-error rejection";
  await assert.rejects(
    reserveSession("/state", "error-tests", "awesome-emulator-cli-session-abcd1234-error-tests", () => "owner-start"),
    (error) => error === "non-error rejection",
  );
});

test("ignores only missing session files when removing a session", async () => {
  state.unlinkError = Object.assign(new Error("missing"), { code: "ENOENT" });
  await removeSession("/state", "error-tests");

  state.unlinkError = Object.assign(new Error("directory cannot be unlinked"), { code: "EISDIR" });
  await assert.rejects(removeSession("/state", "error-tests"), { code: "EISDIR" });

  state.unlinkError = new Error("generic unlink failure");
  await assert.rejects(removeSession("/state", "error-tests"), /generic unlink failure/);

  state.unlinkError = "non-error rejection";
  await assert.rejects(removeSession("/state", "error-tests"), (error) => error === "non-error rejection");
});
