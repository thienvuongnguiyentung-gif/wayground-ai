import os from "node:os";
import { loadConfig } from "./config.js";
import { startBridge } from "./server.js";

function lanAddresses() {
  const addresses = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal) addresses.push(item.address);
    }
  }
  return addresses;
}

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(`\n[BŁĄD] ${err.message}\n`);
    process.exit(1);
  }

  const bridge = await startBridge(config);
  const local = `http://127.0.0.1:${bridge.port}`;
  console.log("");
  console.log("Wayground AI Bridge");
  console.log(`  provider: ${config.provider}`);
  console.log(`  model:    ${config.model || config.openaiModel}`);
  console.log(`  config:   ${config.configPath}`);
  console.log(`  local:    ${local}`);
  if (config.host === "0.0.0.0" || config.host === "::") {
    for (const address of lanAddresses()) {
      console.log(`  LAN:      http://${address}:${bridge.port}`);
    }
    console.log("  Uwaga: telefon musi być w tej samej sieci. Dla iOS użyj HTTPS (Tailscale/cloudflared).");
  }
  console.log("");
  console.log("Health check:");
  console.log(`  curl -H "Authorization: Bearer <token>" ${local}/api/health`);
  console.log("");
  console.log("Zatrzymanie: Ctrl+C");

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    console.log(`\nOtrzymano ${signal}, zamykam mostek...`);
    try {
      await bridge.close();
      process.exit(0);
    } catch (err) {
      console.error(err);
      process.exit(1);
    }
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error(`\n[BŁĄD] ${err.message}\n`);
  process.exit(1);
});
