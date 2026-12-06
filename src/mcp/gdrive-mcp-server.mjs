#!/usr/bin/env node
import { createInterface } from "node:readline";
import {
  backupToGdrive,
  getGdriveStatus,
  listGdriveFiles,
  readGdriveText,
  searchGdriveFiles,
  uploadToGdrive,
} from "../integrations/gdrive.mjs";

export const TOOLS = [
  {
    name: "gdrive_status",
    description: "Sprawdza stan połączenia Google Drive (rclone, lista remote, ostatni backup).",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "gdrive_list",
    description: "Listuje pliki i foldery na Google Drive w folderze Antigravity-K53 lub podanej podścieżce.",
    inputSchema: {
      type: "object",
      properties: {
        remotePath: { type: "string", description: "Opcjonalna podścieżka na Google Drive" },
        recursive: { type: "boolean", description: "Czy listować rekurencyjnie" },
      },
    },
  },
  {
    name: "gdrive_search",
    description: "Wyszukuje pliki na Google Drive po wzorcu nazwy.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Szukany fragment nazwy pliku lub wzorzec glob" },
      },
      required: ["query"],
    },
  },
  {
    name: "gdrive_read_text",
    description: "Odczytuje niewielki plik tekstowy (do 100 KB) z Google Drive bez zaśmiecania kontekstu.",
    inputSchema: {
      type: "object",
      properties: {
        remotePath: { type: "string", description: "Ścieżka pliku względem folderu Antigravity-K53" },
      },
      required: ["remotePath"],
    },
  },
  {
    name: "gdrive_upload",
    description: "Wysyła lokalny plik na Google Drive po wcześniejszym skanie sekretów.",
    inputSchema: {
      type: "object",
      properties: {
        localPath: { type: "string", description: "Ścieżka pliku lokalnego" },
        remotePath: { type: "string", description: "Docelowa ścieżka na Google Drive" },
      },
      required: ["localPath"],
    },
  },
  {
    name: "gdrive_backup_sessions",
    description: "Wykonuje kopię zapasową sesji, historii zmian i ocen zadań na Google Drive.",
    inputSchema: {
      type: "object",
      properties: {
        includeWorkspace: { type: "boolean", description: "Czy dołączyć bieżący katalog roboczy" },
        workspacePath: { type: "string", description: "Opcjonalna ścieżka do katalogu roboczego" },
      },
    },
  },
];

function toolResult(data, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export async function handleMcpRequest(msg) {
  if (!msg || typeof msg !== "object") return null;
  const { id, method, params } = msg;

  // Powiadomienia bez id nie zwracają odpowiedzi
  if (id === undefined || id === null) {
    return null;
  }

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "k53-gdrive", version: "1.0.0" },
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: TOOLS },
    };
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments || {};

    try {
      let res;
      switch (toolName) {
        case "gdrive_status":
          res = getGdriveStatus();
          return { jsonrpc: "2.0", id, result: toolResult(res) };
        case "gdrive_list":
          res = listGdriveFiles({ remotePath: args.remotePath || "", recursive: Boolean(args.recursive) });
          return { jsonrpc: "2.0", id, result: toolResult(res, !res.ok) };
        case "gdrive_search":
          res = searchGdriveFiles({ query: args.query });
          return { jsonrpc: "2.0", id, result: toolResult(res, !res.ok) };
        case "gdrive_read_text":
          res = readGdriveText({ remotePath: args.remotePath });
          return { jsonrpc: "2.0", id, result: toolResult(res, !res.ok) };
        case "gdrive_upload":
          res = uploadToGdrive({ localPath: args.localPath, remotePath: args.remotePath || "" });
          return { jsonrpc: "2.0", id, result: toolResult(res, !res.ok) };
        case "gdrive_backup_sessions":
          res = backupToGdrive({
            includeWorkspace: Boolean(args.includeWorkspace),
            workspacePath: args.workspacePath || null,
          });
          return { jsonrpc: "2.0", id, result: toolResult(res, !res.ok) };
        default:
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Nieznane narzędzie: ${toolName}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: toolResult({ ok: false, error: err?.message || String(err) }, true),
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Nieobsługiwana metoda MCP: ${method}` },
  };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const resp = await handleMcpRequest(req);
      if (resp) {
        process.stdout.write(JSON.stringify(resp) + "\n");
      }
    } catch (err) {
      process.stderr.write(`[k53-gdrive-mcp] parse error: ${err?.message || err}\n`);
    }
  });
}
