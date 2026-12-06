import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const MCP_SERVER = new URL("../src/mcp/gdrive-mcp-server.mjs", import.meta.url).pathname;

describe("gdrive stdio MCP server", () => {
  let tmpRoot;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-mcp-test-"));
  });

  after(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("speaks valid JSON-RPC 2.0 over stdio and blocks secret uploads", async () => {
    const child = spawn("node", [MCP_SERVER], {
      env: { ...process.env, K53_HOME: join(tmpRoot, "k53"), GEMINI_HOME: join(tmpRoot, "gemini") },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = [];
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const l of lines) {
        if (l.trim()) responses.push(JSON.parse(l));
      }
    });

    const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");

    const secretFile = join(tmpRoot, "leak.txt");
    const fakeGhToken = ["ghp_", "AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("");
    writeFileSync(secretFile, `token=${fakeGhToken}\n`, "utf8");

    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "gdrive_status", arguments: {} } });
    send({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "gdrive_upload", arguments: { localPath: secretFile } },
    });

    const deadline = Date.now() + 4000;
    while (responses.length < 4 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
    }

    child.stdin.end();
    await new Promise((r) => child.once("close", r));

    assert.equal(responses.length, 4);
    assert.equal(responses[0].result.serverInfo.name, "k53-gdrive");
    assert.ok(responses[1].result.tools.some((t) => t.name === "gdrive_backup_sessions"));

    const statusPayload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(typeof statusPayload.rcloneInstalled, "boolean");

    assert.equal(responses[3].result.isError, true);
    assert.ok(responses[3].result.content[0].text.includes("Zablokowano"));
  });
});
