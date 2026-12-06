import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { randomBytes } from "node:crypto";

import { createWebServer } from "../src/web/server.mjs";
import { validateInputEvent } from "../src/core/remote-input.mjs";

function encodeClientFrame(opcode, payloadBuf) {
  const mask = randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payloadBuf[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, mask, masked]);
}

describe("WebSocket /ws/input & Phone Touchpad server", () => {
  let tmpRoot;
  let origK53;
  let origGemini;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-ws-test-"));
    origK53 = process.env.K53_HOME;
    origGemini = process.env.GEMINI_HOME;
    process.env.K53_HOME = join(tmpRoot, "k53");
    process.env.GEMINI_HOME = join(tmpRoot, "gemini");
  });

  after(() => {
    if (origK53 === undefined) delete process.env.K53_HOME;
    else process.env.K53_HOME = origK53;
    if (origGemini === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = origGemini;
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("serves touchpad PWA, rejects unauthorized WS/REST, and handles RFC 6455 frames", async () => {
    const dispatched = [];
    const mockController = {
      dispatch: async (raw) => {
        const v = validateInputEvent(raw);
        if (!v.ok) return v;
        if (v.event.type === "ping") return { ok: true, pong: true };
        dispatched.push(v.event);
        return { ok: true };
      },
      getStatus: () => ({ backend: "xdotool", sessionType: "x11", display: ":0", ready: true, tools: { xclip: true } }),
      close: () => {},
    };

    const srv = await createWebServer({
      host: "127.0.0.1",
      port: 0,
      token: "test-phone-tok",
      inputController: mockController,
    });
    const base = `http://127.0.0.1:${srv.port}`;

    try {
      // 1. Statyczne pliki Touchpada
      for (const p of ["/touchpad", "/touchpad.css", "/touchpad.js"]) {
        const r = await fetch(`${base}${p}`);
        assert.equal(r.status, 200, `Expected 200 for ${p}`);
      }

      // 2. Odrzucenie nieautoryzowanego HTTP /api/remote-input
      const unauthHttp = await fetch(`${base}/api/remote-input`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "click", button: "left" }),
      });
      assert.equal(unauthHttp.status, 401);

      // 3. Odrzucenie nieautoryzowanego upgrade WebSocket /ws/input
      const unauthWsStatus = await new Promise((resolve) => {
        const sock = createConnection({ host: "127.0.0.1", port: srv.port }, () => {
          const key = randomBytes(16).toString("base64");
          sock.write(
            `GET /ws/input HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
          );
        });
        sock.once("data", (d) => {
          sock.destroy();
          resolve(d.toString("utf8").split("\r\n")[0]);
        });
      });
      assert.ok(unauthWsStatus.includes("401"));

      // 4. Autoryzowane polaczenie WebSocket RFC 6455 + ramki move/click/scroll/key/type/ping
      const wsResult = await new Promise((resolve, reject) => {
        const sock = createConnection({ host: "127.0.0.1", port: srv.port }, () => {
          const key = randomBytes(16).toString("base64");
          sock.write(
            `GET /ws/input?token=test-phone-tok HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
          );
        });

        let upgraded = false;
        let receivedPong = false;
        let rawBuf = Buffer.alloc(0);

        sock.on("data", (chunk) => {
          rawBuf = Buffer.concat([rawBuf, chunk]);
          if (!upgraded) {
            const idx = rawBuf.indexOf("\r\n\r\n");
            if (idx < 0) return;
            const head = rawBuf.subarray(0, idx).toString("utf8");
            rawBuf = rawBuf.subarray(idx + 4);
            assert.ok(head.includes("101 Switching Protocols"));
            upgraded = true;

            const msgs = [
              { type: "move", dx: 15, dy: -10 },
              { type: "click", button: "left" },
              { type: "scroll", dy: 3 },
              { type: "key", key: "Enter" },
              { type: "type", text: "Zażółć" },
            ];
            for (const m of msgs) {
              sock.write(encodeClientFrame(0x1, Buffer.from(JSON.stringify(m), "utf8")));
            }
            // Wyslij WS control Ping (opcode 0x9)
            sock.write(encodeClientFrame(0x9, Buffer.from("hi")));
            return;
          }

          // Odczytaj odpowiedz Pong (0xA)
          if (!receivedPong && rawBuf.length >= 2 && (rawBuf[0] & 0x0f) === 0xA) {
            receivedPong = true;
            sock.write(encodeClientFrame(0x8, Buffer.alloc(0)));
            sock.end();
          }
        });

        sock.on("close", () => resolve({ upgraded, receivedPong }));
        sock.on("error", reject);
      });

      assert.equal(wsResult.upgraded, true);
      assert.equal(wsResult.receivedPong, true);
      assert.equal(dispatched.length, 5);
      assert.deepEqual(dispatched[0], { type: "move", dx: 15, dy: -10 });
      assert.deepEqual(dispatched[1], { type: "click", button: "left" });
      assert.deepEqual(dispatched[2], { type: "scroll", dx: 0, dy: 3 });
      assert.deepEqual(dispatched[3], { type: "key", key: "Enter" });
      assert.deepEqual(dispatched[4], { type: "type", text: "Zażółć" });

      // 5. Autoryzowany HTTP batch + /api/phone/info
      const batchRes = await fetch(`${base}/api/remote-input`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test-phone-tok",
        },
        body: JSON.stringify({ events: [{ type: "click", button: "right" }, { type: "key", key: "Escape" }] }),
      });
      assert.equal(batchRes.status, 200);
      assert.equal(dispatched.length, 7);

      const infoRes = await fetch(`${base}/api/phone/info`, {
        headers: { Authorization: "Bearer test-phone-tok" },
      });
      assert.equal(infoRes.status, 200);
      const info = await infoRes.json();
      assert.ok(info.touchpadUrl.includes(`:${srv.port}/touchpad?token=test-phone-tok`));
      assert.equal(info.inputStatus.backend, "xdotool");
    } finally {
      await srv.close();
    }
  });
});
