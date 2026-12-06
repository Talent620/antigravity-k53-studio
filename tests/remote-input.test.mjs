import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createInputController,
  formatXdotoolCommand,
  formatYdotoolArgs,
  validateInputEvent,
} from "../src/core/remote-input.mjs";
import { getLanIpAddresses, getOrCreatePhoneToken, getPhoneTokenPath } from "../src/lib/network.mjs";

describe("remote-input & network phone pairing", () => {
  let tmpRoot;
  let origK53;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-input-test-"));
    origK53 = process.env.K53_HOME;
    process.env.K53_HOME = join(tmpRoot, "k53");
  });

  after(() => {
    if (origK53 === undefined) delete process.env.K53_HOME;
    else process.env.K53_HOME = origK53;
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("validates, clamps, and rejects unsafe input events", () => {
    const move = validateInputEvent({ type: "move", dx: 999, dy: -800 });
    assert.equal(move.ok, true);
    assert.deepEqual(move.event, { type: "move", dx: 500, dy: -500 });

    const scroll = validateInputEvent({ type: "scroll", dy: 99 });
    assert.equal(scroll.ok, true);
    assert.equal(scroll.event.dy, 30);

    const badBtn = validateInputEvent({ type: "click", button: "hack" });
    assert.equal(badBtn.ok, false);

    const badKey = validateInputEvent({ type: "key", key: "rm -rf /" });
    assert.equal(badKey.ok, false);

    const goodKey = validateInputEvent({ type: "key", key: "ctrl+c" });
    assert.equal(goodKey.ok, true);

    const badCtrl = validateInputEvent({ type: "type", text: "abc\u0007def" });
    assert.equal(badCtrl.ok, false);

    const polish = validateInputEvent({ type: "type", text: "Zażółć gęślą jaźń" });
    assert.equal(polish.ok, true);
  });

  it("formats X11 xdotool pipe commands and Wayland ydotool args accurately", () => {
    assert.equal(
      formatXdotoolCommand({ type: "move", dx: -15, dy: -8 }),
      "mousemove_relative -- -15 -8\n"
    );
    assert.equal(
      formatXdotoolCommand({ type: "dblclick", button: "left" }),
      "click --repeat 2 --delay 60 1\n"
    );
    assert.equal(
      formatXdotoolCommand({ type: "scroll", dy: -3, dx: 0 }),
      "click --repeat 3 --delay 12 4\n"
    );
    assert.equal(
      formatXdotoolCommand({ type: "key", key: "ctrl+v" }),
      "key --clearmodifiers ctrl+v\n"
    );

    assert.deepEqual(formatYdotoolArgs({ type: "move", dx: -10, dy: 5 }, { modernFlags: true }), [
      "mousemove",
      "-x",
      "-10",
      "-y",
      "5",
    ]);
    assert.deepEqual(formatYdotoolArgs({ type: "click", button: "right" }), ["click", "0xC1"]);
  });

  it("routes Polish UTF-8 text via xclip+ctrl+v and ASCII via xdotool type", async () => {
    const piped = [];
    const execCalls = [];
    const ctrl = createInputController({
      backend: { backend: "xdotool", ready: true, tools: { xdotool: true, xclip: true } },
      customPipe: { write: (s) => piped.push(s) },
      customExec: (cmd, args, opts) => execCalls.push({ cmd, args, input: opts?.input ?? null }),
    });

    await ctrl.dispatch({ type: "move", dx: 12, dy: -4 });
    await ctrl.dispatch({ type: "type", text: "Hello" });
    await ctrl.dispatch({ type: "type", text: "Cześć K53!" });
    ctrl.close();

    assert.equal(piped[0], "mousemove_relative -- 12 -4\n");
    assert.equal(execCalls[0].cmd, "xdotool");
    assert.deepEqual(execCalls[0].args, ["type", "--clearmodifiers", "--delay", "6", "--", "Hello"]);

    assert.equal(execCalls[1].cmd, "xclip");
    assert.equal(execCalls[1].input, "Cześć K53!");
    assert.equal(piped[1], "key --clearmodifiers ctrl+v\n");
  });

  it("filters virtual interfaces and manages persistent 0600 phone token", () => {
    const ips = getLanIpAddresses({
      lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
      docker0: [{ family: "IPv4", address: "172.17.0.1", internal: false }],
      veth123: [{ family: "IPv4", address: "10.0.5.1", internal: false }],
      enp2s0: [{ family: "IPv4", address: "192.168.1.50", internal: false }],
      wlp3s0: [{ family: "IPv4", address: "192.168.1.77", internal: false }],
    });

    assert.equal(ips.length, 2);
    assert.equal(ips[0].iface, "wlp3s0");
    assert.equal(ips[0].address, "192.168.1.77");

    const tok1 = getOrCreatePhoneToken();
    const tok2 = getOrCreatePhoneToken();
    assert.equal(tok1, tok2);
    assert.ok(tok1.length >= 24);

    const mode = statSync(getPhoneTokenPath()).mode & 0o777;
    assert.equal(mode, 0o600);

    const tok3 = getOrCreatePhoneToken({ rotate: true });
    assert.notEqual(tok3, tok1);
  });
});
