import { createHash } from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD_BYTES = 64 * 1024;

export function encodeTextFrame(text) {
  const payload = Buffer.from(String(text || ""), "utf8");
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

function encodeControlFrame(opcode, payload = Buffer.alloc(0)) {
  const len = Math.min(payload.length, 125);
  const header = Buffer.alloc(2);
  header[0] = 0x80 | (opcode & 0x0f);
  header[1] = len;
  return Buffer.concat([header, payload.subarray(0, len)]);
}

export function attachWebSocketServer(
  httpServer,
  { path = "/ws/input", verifyAuth = null, onMessage = null, onConnection = null, onClose = null } = {}
) {
  const clients = new Set();

  const upgradeHandler = (req, socket) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (url.pathname !== path) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (String(req.headers.upgrade || "").toLowerCase() !== "websocket" || !req.headers["sec-websocket-key"]) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (verifyAuth && !verifyAuth(req, url)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const key = String(req.headers["sec-websocket-key"]).trim();
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n")
    );

    const client = {
      socket,
      sendText: (str) => {
        if (!socket.destroyed) socket.write(encodeTextFrame(str));
      },
      sendJson: (obj) => {
        if (!socket.destroyed) socket.write(encodeTextFrame(JSON.stringify(obj)));
      },
      close: () => {
        if (!socket.destroyed) {
          try {
            socket.write(encodeControlFrame(0x8));
          } catch {
            // ignore
          }
          socket.end();
        }
      },
    };

    clients.add(client);
    if (onConnection) onConnection(client, req, url);

    let buffer = Buffer.alloc(0);
    let fragments = [];

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length >= 2) {
        const b0 = buffer[0];
        const b1 = buffer[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          const bigLen = buffer.readBigUInt64BE(2);
          if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
            socket.destroy();
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }

        if (payloadLen > MAX_PAYLOAD_BYTES) {
          socket.destroy();
          return;
        }

        const maskLen = masked ? 4 : 0;
        const frameTotalLen = offset + maskLen + payloadLen;
        if (buffer.length < frameTotalLen) return;

        let payload = buffer.subarray(offset + maskLen, frameTotalLen);
        if (masked) {
          const maskKey = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.allocUnsafe(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i] ^ maskKey[i % 4];
          }
          payload = unmasked;
        }

        buffer = buffer.subarray(frameTotalLen);

        if (opcode === 0x8) {
          // Close
          try {
            socket.write(encodeControlFrame(0x8, payload.subarray(0, 2)));
          } catch {
            // ignore
          }
          socket.end();
          return;
        }

        if (opcode === 0x9) {
          // Ping -> Pong
          if (!socket.destroyed) socket.write(encodeControlFrame(0xA, payload));
          continue;
        }

        if (opcode === 0xA) {
          // Pong
          continue;
        }

        if (opcode === 0x1 || opcode === 0x0) {
          fragments.push(payload);
          if (fin) {
            const fullText = Buffer.concat(fragments).toString("utf8");
            fragments = [];
            if (onMessage) {
              Promise.resolve(onMessage(fullText, client)).catch(() => {});
            }
          }
        }
      }
    });

    const cleanup = () => {
      clients.delete(client);
      if (onClose) onClose(client);
    };

    socket.on("close", cleanup);
    socket.on("error", cleanup);
  };

  httpServer.on("upgrade", upgradeHandler);

  return {
    clients,
    closeAll: () => {
      for (const c of clients) {
        c.close();
      }
      clients.clear();
    },
  };
}
