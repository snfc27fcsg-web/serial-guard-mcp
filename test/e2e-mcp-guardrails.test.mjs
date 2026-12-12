import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startSerialGuardServer } from "../dist/index.js";
import { generateSampleIntelHex } from "../dist/serial/firmware-inspector.js";

test("SerialGuard v2 E2E: 15 MCP tools, YAML+Jexl Policy-as-Code, Binary Modbus RTU CRC16, G-code/SCPI, Agent SSE, Multi-Visitor Sandboxes, XMODEM-CRC & SHA-256 chain", async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "serialguard-v2-e2e-"));
  const srv = await startSerialGuardServer({ port: 0, dataDir: tmpData });
  const baseUrl = `http://127.0.0.1:${srv.port}`;

  const client = new Client({ name: "e2e-verifier", version: "2.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
  await client.connect(transport);

  try {
    // 1. Verify all 15 MCP tools (including modbus_rtu_transfer)
    const { tools } = await client.listTools();
    assert.equal(tools.length, 15, `Expected 15 MCP tools, got ${tools.length}`);

    // 2. Safe UART command passes YAML + Jexl envelope
    const safeRes = await client.callTool({
      name: "serial_send",
      arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "SET PWM 160" },
    });
    assert.ok(!safeRes.isError);
    assert.match(safeRes.content[0].text, /PWM=160/);

    // 3. Multi-Protocol YAML + Jexl Guard: 3D Printer Marlin G-code M104 S315 (>265C limit) is HARD DENIED!
    const gcodeRes = await client.callTool({
      name: "serial_send",
      arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "M104 S315" },
    });
    assert.equal(gcodeRes.isError, true);
    assert.match(gcodeRes.content[0].text, /GCODE_3D_PRINTER_THERMAL_BOUNDS/);

    // 4. Binary Modbus RTU CRC-16 Read (FC 0x03) succeeds, while bad CRC-16 frame is blocked by YAML rule!
    const mbRead = await client.callTool({
      name: "modbus_rtu_transfer",
      arguments: { port: "SIM://MODBUS-PLC-NODE01", slaveId: 1, functionCode: 3, address: 0, valueOrCount: 4 },
    });
    assert.ok(!mbRead.isError);
    assert.match(mbRead.content[0].text, /MODBUS_RTU_OK/);

    const badCrcRes = await client.callTool({
      name: "serial_send",
      arguments: { port: "SIM://MODBUS-PLC-NODE01", command: "01 06 00 02 00 00 FF FF" },
    });
    assert.equal(badCrcRes.isError, true);
    assert.match(badCrcRes.content[0].text, /MODBUS_CRC_INTEGRITY_GATE/);

    // 5. YAML Policy-as-Code Dry-Run & Live Hot-Reload test
    const dryRes = await (
      await fetch(`${baseUrl}/api/policies/dry-run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ port: "SIM://ESP32-THERMAL-RIG", command: "SOUR:VOLT 19.5" }),
      })
    ).json();
    assert.equal(dryRes.verdict.decision, "REQUIRE_APPROVAL");
    assert.equal(dryRes.verdict.ruleId, "SCPI_BENCH_PSU_OVERVOLTAGE_GUARD");

    // 6. Blocking HITL suspension & TOCTOU Context Pin Drift Abort
    const toctouPromise = client.callTool({
      name: "serial_send",
      arguments: { port: "SIM://ESP32-THERMAL-RIG", command: "SET RELAY 0", waitForApprovalMs: 15000 },
    });
    await new Promise((r) => setTimeout(r, 120));
    const ov = await (await fetch(`${baseUrl}/api/overview`)).json();
    assert.equal(ov.approvals.pending.length, 1);
    const hitlId = ov.approvals.pending[0].id;

    // Flip physical GPIO Write-Protect slide switch ON while AI is suspended!
    await fetch(`${baseUrl}/api/twins/${encodeURIComponent("SIM://ESP32-THERMAL-RIG")}/gpio-lock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locked: true }),
    });
    await fetch(`${baseUrl}/api/approvals/${hitlId}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approved: true }),
    });
    const toctouOut = await toctouPromise;
    assert.equal(toctouOut.isError, true);
    assert.match(toctouOut.content[0].text, /TOCTOU_CONTEXT_PIN_DRIFT/);

    // Unlock default sandbox GPIO WP
    await fetch(`${baseUrl}/api/twins/${encodeURIComponent("SIM://ESP32-THERMAL-RIG")}/gpio-lock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locked: false }),
    });

    // 7. Multi-Visitor Session Sandbox Isolation: Visitor A locking GPIO WP does NOT lock Visitor B!
    await fetch(`${baseUrl}/api/twins/${encodeURIComponent("SIM://ESP32-THERMAL-RIG")}/gpio-lock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sandbox-session": "sb_visitor_alpha" },
      body: JSON.stringify({ locked: true }),
    });
    const ovAlpha = await (
      await fetch(`${baseUrl}/api/overview`, { headers: { "x-sandbox-session": "sb_visitor_alpha" } })
    ).json();
    const ovBeta = await (
      await fetch(`${baseUrl}/api/overview`, { headers: { "x-sandbox-session": "sb_visitor_beta" } })
    ).json();
    assert.equal(ovAlpha.twins["SIM://ESP32-THERMAL-RIG"].gpioWriteProtect, true);
    assert.equal(ovBeta.twins["SIM://ESP32-THERMAL-RIG"].gpioWriteProtect, false, "Visitor Beta sandbox must remain isolated!");

    // 8. Live Agent SSE Playground (/api/agent/chat) natural-language multi-turn execution
    const agentResp = await fetch(`${baseUrl}/api/agent/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sandbox-session": "sb_visitor_beta" },
      body: JSON.stringify({
        prompt: "读取当前传感器温度并把风扇调到 PWM 190 降温",
        activePort: "SIM://ESP32-THERMAL-RIG",
      }),
    });
    const sseText = await agentResp.text();
    assert.match(sseText, /get_hardware_telemetry/);
    assert.match(sseText, /PWM=190/);

    // 9. XMODEM-CRC Firmware Flash + SHA-256 Tamper-Evident Audit Chain
    const goodHex = generateSampleIntelHex({ corruptChecksum: false, versionTag: "v3.2.0" });
    const flashPromise = client.callTool({
      name: "serial_xmodem_send",
      arguments: { port: "SIM://STM32-BOOTLOADER", content: goodHex, fileName: "good_v3.2.0.hex", mode: "crc" },
    });
    await new Promise((r) => setTimeout(r, 120));
    const ovFlash = await (await fetch(`${baseUrl}/api/overview`)).json();
    await fetch(`${baseUrl}/api/approvals/${ovFlash.approvals.pending[0].id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approved: true }),
    });
    const flashOut = await flashPromise;
    assert.ok(!flashOut.isError);
    assert.match(flashOut.content[0].text, /XMODEM_SUCCESS/);

    const verClean = await (await fetch(`${baseUrl}/api/audit/verify`)).json();
    assert.equal(verClean.integrity.valid, true);
  } finally {
    await transport.close();
    await client.close();
    await srv.close();
  }
});
