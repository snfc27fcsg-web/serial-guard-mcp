// ============================================================================
// SerialGuard 14-Tool MCP Server (Streamable HTTP + Stdio)
// Combines @yuanchilin/mcp-serial 10 UART/XMODEM tools + HardwareGuardrails
// ============================================================================

import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SerialPort } from "serialport";
import { PortRegistry, type Audience } from "../serial/port-registry.js";
import { inspectFirmwareBuffer } from "../serial/firmware-inspector.js";
import { buildModbusRtuFrame } from "../serial/protocol-decoder.js";
import { virtualHardwareBus, type VirtualHardwareBus } from "../simulator/virtual-boards.js";
import { HardwarePolicyEngine } from "../guardrails/policy-engine.js";
import type { IndustrialFieldbusRuntime } from "../enterprise/fieldbus-runtime.js";
import type { RbacRole } from "../enterprise/sqlite-store.js";
import { XpiaGuard } from "../enterprise/xpia-guard.js";
import type { UpstreamMcpProxyManager } from "../enterprise/upstream-proxy.js";
import type { ManualRagService } from "../enterprise/manual-rag.js";

const PORT_HINT =
  "Target serial port (e.g. SIM://ESP32-THERMAL-RIG, SIM://MODBUS-PLC-NODE01, SIM://STM32-BOOTLOADER, COM3, /dev/ttyUSB0). Required when multiple ports are open.";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createSerialGuardMcpServer(
  registry: PortRegistry,
  policy: HardwarePolicyEngine,
  opts: {
    audience?: Audience;
    webUrl?: string;
    defaultApprovalWaitMs?: number;
    hwBus?: VirtualHardwareBus;
    fieldbus?: IndustrialFieldbusRuntime;
    callerRole?: RbacRole;
    allowedZones?: string[];
    xpiaGuard?: XpiaGuard;
    upstreamProxy?: UpstreamMcpProxyManager;
    manualRag?: ManualRagService;
  } = {}
): McpServer {
  const audience: Audience = opts.audience ?? "local";
  const webUrl = opts.webUrl ?? "http://localhost:3456";
  const defaultWaitMs = opts.defaultApprovalWaitMs ?? 90_000;
  const hwBus = opts.hwBus ?? virtualHardwareBus;
  const fieldbus = opts.fieldbus;
  const callerRole: RbacRole = opts.callerRole ?? "agent_operator";
  const allowedZones: string[] = opts.allowedZones && opts.allowedZones.length > 0 ? opts.allowedZones : ["*"];
  const isZoneAllowed = (zoneOrUpstream: string) =>
    allowedZones.includes("*") || allowedZones.includes(zoneOrUpstream);
  const xpia = opts.xpiaGuard ?? new XpiaGuard();
  const upstreamProxy = opts.upstreamProxy;
  const manualRag = opts.manualRag;

  const sanitizeDeviceOutput = (port: string, tool: string, rawText: string) => {
    const scan = xpia.scan(rawText, `${tool}@${port}`);
    if (scan.flagged) {
      policy.audit.append({
        port,
        tool,
        commandPreview: `[XPIA_DEVICE_REPLY_REDACTED] ${scan.matchedPatterns.join(",")}`,
        args: { risk: scan.risk, matchedPatterns: scan.matchedPatterns },
        verdict: "DENIED_POLICY",
        ruleId: "XPIA_FIRMWARE_PROMPT_INJECTION",
        reason: scan.explanation,
      });
    }
    return scan;
  };

  const visiblePort = (p: string) => registry.visible(p, audience);
  const resolveTarget = (p?: unknown) => registry.resolve(p, audience);
  const openNames = () => registry.openPortNames(audience);

  const server = new McpServer({
    name: "serial-guard-mcp",
    version: "5.1.0",
  });

  // 1. list_ports (Physical OS SerialPorts + Built-in Virtual Hardware Twins)
  server.tool(
    "list_ports",
    "List all available physical COM/tty serial ports and built-in Virtual Hardware Twins (SIM://*), showing open status and active baud rates.",
    {},
    async () => {
      try {
        let hwPorts: Array<Record<string, unknown>> = [];
        try {
          const rawHw = await SerialPort.list();
          hwPorts = rawHw
            .filter((p) => visiblePort(p.path))
            .map((p) => {
              const s = registry.get(p.path, audience);
              const active = !!s && s.isActive();
              return { ...p, simulated: false, open: active, baudRate: active ? s!.baudRate : undefined };
            });
        } catch {
          hwPorts = [];
        }

        const simPorts = hwBus
          .listVirtualPorts()
          .filter((vp) => visiblePort(vp.path))
          .map((vp) => {
            const s = registry.get(vp.path, audience);
            const active = !!s && s.isActive();
            return {
              ...vp,
              open: active,
              baudRate: active ? s!.baudRate : vp.defaultBaudRate,
            };
          });

        const all = [...simPorts, ...hwPorts];
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  openPorts: openNames(),
                  totalAvailable: all.length,
                  ports: all,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `list_ports failed: ${errText(error)}` }] };
      }
    }
  );

  // 2. serial_start
  server.tool(
    "serial_start",
    "Open a physical serial port (COM3, /dev/ttyUSB0) or Virtual Hardware Twin (SIM://ESP32-THERMAL-RIG, SIM://MODBUS-PLC-NODE01, SIM://STM32-BOOTLOADER) with an isolated 1MB ring buffer.",
    {
      port: z.string().describe("Port path to open (e.g. SIM://ESP32-THERMAL-RIG or COM3)"),
      baudRate: z.number().int().positive().optional().default(115200).describe("Baud rate (e.g. 9600, 115200)"),
    },
    async ({ port, baudRate }) => {
      if (!visiblePort(port)) {
        return { isError: true, content: [{ type: "text", text: `Port ${port} is not accessible.` }] };
      }
      try {
        const session = await registry.open(port, baudRate);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  ok: true,
                  message: `Opened ${port} @ ${baudRate} baud`,
                  status: session.getStatus(),
                  controlPlane: webUrl,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `Failed to open ${port}: ${errText(error)}` }] };
      }
    }
  );

  // 3. serial_stop
  server.tool(
    "serial_stop",
    "Close an open serial port. Must specify `port`, or explicitly pass `all: true` to close all open ports.",
    {
      port: z.string().optional().describe(PORT_HINT),
      all: z.boolean().optional().default(false).describe("Set true to close all open ports"),
    },
    async ({ port, all }) => {
      const plan = registry.planStop(port, all, audience);
      if (!plan.ok) {
        return { isError: true, content: [{ type: "text", text: plan.error }] };
      }
      for (const p of plan.ports) {
        await registry.close(p);
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ closed: plan.ports, remainingOpen: openNames() }, null, 2) }],
      };
    }
  );

  // 4. serial_status
  server.tool(
    "serial_status",
    "Inspect multi-port connection status, RX/TX byte counters, ring-buffer utilization, and active circuit breakers.",
    {
      port: z.string().optional().describe("Optional specific port to inspect"),
    },
    async ({ port }) => {
      if (port) {
        const r = resolveTarget(port);
        if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  portStatus: r.session.getStatus(),
                  hardwareContext: policy.captureContextPin(r.session.port),
                  circuitBreakers: policy.getCircuitBreakerStatus(),
                },
                null,
                2
              ),
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                openPorts: registry.list(audience),
                circuitBreakers: policy.getCircuitBreakerStatus(),
                pendingApprovals: policy.getPending().length,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 5. serial_read
  server.tool(
    "serial_read",
    "Incrementally read new UART data received in a port's persistent ring buffer since the last read cursor.",
    {
      port: z.string().optional().describe(PORT_HINT),
      maxLines: z.number().int().min(1).max(2000).optional().default(80),
    },
    async ({ port, maxLines }) => {
      const r = resolveTarget(port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      const { text, newOffset } = r.session.buffer.getSince(r.session.buffer.agentReadOffset);
      r.session.buffer.agentReadOffset = newOffset;
      const rawLines = text ? text.split(/\r?\n/).slice(-maxLines).join("\n") : "(no new UART data)";
      const scan = sanitizeDeviceOutput(r.session.port, "serial_read", rawLines);
      const header = scan.flagged
        ? `[${r.session.port} offset=${newOffset} XPIA_REDACTED=${scan.matchedPatterns.join(",")}]`
        : `[${r.session.port} offset=${newOffset}]`;
      return {
        content: [{ type: "text", text: `${header}\n${scan.sanitizedReply}` }],
      };
    }
  );

  // 6. serial_clear_buffer
  server.tool(
    "serial_clear_buffer",
    "Clear the server-side ring buffer of a specific open serial port.",
    { port: z.string().optional().describe(PORT_HINT) },
    async ({ port }) => {
      const r = resolveTarget(port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      r.session.buffer.clear();
      return { content: [{ type: "text", text: `Cleared ring buffer for ${r.session.port}.` }] };
    }
  );

  // 7. serial_send (Guardrail-gated + 5 response modes + Blocking HITL + TOCTOU Pin!)
  server.tool(
    "serial_send",
    "Send a command over UART and collect the device response (supports line, timeout, marker, regex, length modes). Protected by Hardware Semantic Guardrails & Human-in-the-Loop approval.",
    {
      port: z.string().optional().describe(PORT_HINT),
      command: z.string().describe("Command string to transmit (e.g. 'STATUS', 'SET PWM 150', 'WRITE REG 40002 90')"),
      lineEnding: z.string().optional().default("\r\n"),
      timeoutMs: z.number().int().min(100).max(30000).optional().default(2500),
      responseMode: z.enum(["line", "timeout", "marker", "regex", "length"]).optional().default("line"),
      endMarker: z.string().optional(),
      expectedLength: z.number().int().optional(),
      approvalToken: z.string().optional().describe("Optional single-use cryptographic approval token"),
      waitForApprovalMs: z.number().int().min(0).max(300000).optional().describe("How long to block waiting for human operator approval in Control Plane"),
    },
    async (args) => {
      const r = resolveTarget(args.port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      const targetPort = r.session.port;

      const gated = await policy.gateAndExecute({
        port: targetPort,
        tool: "serial_send",
        commandPreview: args.command,
        args: { ...args, port: targetPort },
        commandText: args.command,
        approvalToken: args.approvalToken,
        waitForHumanMs: args.waitForApprovalMs ?? defaultWaitMs,
        execute: () =>
          r.session.send(args.command, args.lineEnding, args.timeoutMs, {
            responseMode: args.responseMode,
            endMarker: args.endMarker,
            expectedLength: args.expectedLength,
          }),
      });

      if (gated.status === "blocked") {
        upstreamProxy?.recordTraffic({
          source: "builtin",
          upstreamId: targetPort,
          tool: "serial_send",
          callerRole,
          argsPreview: args.command,
          verdict: "BLOCKED",
          ruleId: gated.verdict.ruleId,
          latencyMs: gated.auditRecord.latencyMs,
          xpiaFlagged: false,
          responsePreview: gated.verdict.summary,
        });
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "GUARDRAIL_BLOCKED",
                  port: targetPort,
                  ruleId: gated.verdict.ruleId,
                  reason: gated.verdict.summary,
                  details: gated.verdict.details,
                  auditSeq: gated.auditRecord.seq,
                  auditHash: gated.auditRecord.hash.slice(0, 16),
                },
                null,
                2
              ),
            },
          ],
        };
      }

      if (gated.status === "pending_token") {
        upstreamProxy?.recordTraffic({
          source: "builtin",
          upstreamId: targetPort,
          tool: "serial_send",
          callerRole,
          argsPreview: args.command,
          verdict: "HITL",
          ruleId: gated.request.ruleId,
          latencyMs: 0,
          xpiaFlagged: false,
          responsePreview: gated.request.summary,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "PENDING_HUMAN_APPROVAL",
                  requestId: gated.request.id,
                  port: targetPort,
                  ruleId: gated.request.ruleId,
                  summary: gated.request.summary,
                  approvalTokenHint: "Operator must approve in SerialGuard Control Plane or release token.",
                  controlPlane: webUrl,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      const rawReplyJson = JSON.stringify(gated.result);
      const scan = sanitizeDeviceOutput(targetPort, "serial_send", rawReplyJson);
      const safeDeviceReply = scan.flagged ? JSON.parse(scan.sanitizedReply) : gated.result;

      upstreamProxy?.recordTraffic({
        source: "builtin",
        upstreamId: targetPort,
        tool: "serial_send",
        callerRole,
        argsPreview: args.command,
        verdict: scan.flagged ? "XPIA_REDACTED" : "ALLOW",
        ruleId: scan.flagged ? "XPIA_FIRMWARE_PROMPT_INJECTION" : gated.auditRecord.ruleId,
        latencyMs: gated.auditRecord.latencyMs,
        xpiaFlagged: scan.flagged,
        responsePreview: String(safeDeviceReply),
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "OK",
                port: targetPort,
                command: args.command,
                deviceReply: safeDeviceReply,
                ...(scan.flagged
                  ? {
                      xpiaAlert: {
                        flagged: true,
                        risk: scan.risk,
                        matchedPatterns: scan.matchedPatterns,
                      },
                    }
                  : {}),
                auditSeq: gated.auditRecord.seq,
                auditVerdict: gated.auditRecord.verdict,
                auditHash: gated.auditRecord.hash.slice(0, 16),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 8. serial_write (Raw UART write, Guardrail-gated)
  server.tool(
    "serial_write",
    "Write raw unbuffered data to a serial port without appending line endings or waiting for a reply. Protected by Hardware Semantic Guardrails.",
    {
      port: z.string().optional().describe(PORT_HINT),
      data: z.string().describe("Raw string data to transmit"),
      approvalToken: z.string().optional(),
      waitForApprovalMs: z.number().int().min(0).max(300000).optional(),
    },
    async (args) => {
      const r = resolveTarget(args.port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      const targetPort = r.session.port;

      const gated = await policy.gateAndExecute({
        port: targetPort,
        tool: "serial_write",
        commandPreview: args.data.trim() || "(raw bytes)",
        args: { ...args, port: targetPort },
        commandText: args.data,
        approvalToken: args.approvalToken,
        waitForHumanMs: args.waitForApprovalMs ?? defaultWaitMs,
        execute: async () => {
          await r.session.write(args.data);
          return { writtenBytes: Buffer.byteLength(args.data, "utf-8") };
        },
      });

      if (gated.status !== "executed") {
        return {
          isError: gated.status === "blocked",
          content: [{ type: "text", text: JSON.stringify(gated, null, 2) }],
        };
      }
      return { content: [{ type: "text", text: JSON.stringify({ status: "OK", port: targetPort, ...gated.result }, null, 2) }] };
    }
  );

  // 9. inspect_firmware (Intel HEX / Motorola SREC / Binary Pre-Flight Verification)
  server.tool(
    "inspect_firmware",
    "Run read-only pre-flight integrity verification on Intel HEX, Motorola SREC (S1/S2/S3), or binary firmware (validates line checksums, 32-bit address segments, gaps, and entry address).",
    {
      filePath: z.string().optional().describe("Local firmware file path (.hex, .srec, .bin)"),
      content: z.string().optional().describe("Inline Intel HEX or Motorola SREC text content"),
      name: z.string().optional().default("firmware.hex"),
    },
    async ({ filePath, content, name }) => {
      try {
        const buf = filePath ? await readFile(filePath) : Buffer.from(content ?? "", "utf-8");
        const report = inspectFirmwareBuffer(buf, filePath || name);
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `inspect_firmware failed: ${errText(error)}` }] };
      }
    }
  );

  // 10. serial_xmodem_send (Real XMODEM-CRC / XMODEM-1K Bootloader Flashing + Checksum Gate + HITL)
  server.tool(
    "serial_xmodem_send",
    "Transfer firmware to a target bootloader using XMODEM / XMODEM-CRC / XMODEM-1K protocol. Automatically pre-checks Intel HEX / SREC checksums and pauses for Human-in-the-Loop approval.",
    {
      port: z.string().optional().describe(PORT_HINT),
      filePath: z.string().optional().describe("Local path to firmware image"),
      content: z.string().optional().describe("Inline firmware payload (e.g. Intel HEX text)"),
      fileName: z.string().optional().default("stm32_app.hex"),
      mode: z.enum(["auto", "crc", "checksum", "1k"]).optional().default("crc"),
      approvalToken: z.string().optional(),
      waitForApprovalMs: z.number().int().min(0).max(300000).optional(),
    },
    async (args) => {
      const r = resolveTarget(args.port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      const targetPort = r.session.port;

      let fwBuf: Buffer;
      try {
        fwBuf = args.filePath ? await readFile(args.filePath) : Buffer.from(args.content ?? "", "utf-8");
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: `Failed to read firmware: ${errText(error)}` }] };
      }

      const label = args.filePath || args.fileName;
      const gated = await policy.gateAndExecute({
        port: targetPort,
        tool: "serial_xmodem_send",
        commandPreview: `XMODEM(${args.mode}) ${label} (${fwBuf.length} B)`,
        args: { port: targetPort, fileName: label, mode: args.mode, bytes: fwBuf.length },
        firmwareBuffer: fwBuf,
        firmwareName: label,
        approvalToken: args.approvalToken,
        waitForHumanMs: args.waitForApprovalMs ?? defaultWaitMs,
        execute: () =>
          r.session.xmodemSend(fwBuf, {
            mode: args.mode,
            timeoutMs: 3000,
            handshakeTimeoutMs: 6000,
            maxRetries: 5,
            label,
          }),
      });

      if (gated.status === "blocked") {
        upstreamProxy?.recordTraffic({
          source: "builtin",
          upstreamId: targetPort,
          tool: "serial_xmodem_send",
          callerRole,
          argsPreview: label,
          verdict: "BLOCKED",
          ruleId: gated.verdict.ruleId,
          latencyMs: gated.auditRecord.latencyMs,
          xpiaFlagged: false,
          responsePreview: gated.verdict.summary,
        });
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "GUARDRAIL_BLOCKED",
                  port: targetPort,
                  ruleId: gated.verdict.ruleId,
                  reason: gated.verdict.summary,
                  details: gated.verdict.details,
                  auditSeq: gated.auditRecord.seq,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      if (gated.status === "pending_token") {
        upstreamProxy?.recordTraffic({
          source: "builtin",
          upstreamId: targetPort,
          tool: "serial_xmodem_send",
          callerRole,
          argsPreview: label,
          verdict: "HITL",
          ruleId: gated.request.ruleId,
          latencyMs: 0,
          xpiaFlagged: false,
          responsePreview: gated.request.summary,
        });
        return { content: [{ type: "text", text: JSON.stringify({ status: "PENDING_HUMAN_APPROVAL", request: gated.request }, null, 2) }] };
      }

      upstreamProxy?.recordTraffic({
        source: "builtin",
        upstreamId: targetPort,
        tool: "serial_xmodem_send",
        callerRole,
        argsPreview: `${label} (${fwBuf.length}B)`,
        verdict: gated.result.ok ? "ALLOW" : "ERROR",
        ruleId: gated.auditRecord.ruleId,
        latencyMs: gated.auditRecord.latencyMs,
        xpiaFlagged: false,
        responsePreview: gated.result.ok ? "XMODEM_SUCCESS" : "XMODEM_FAILED",
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: gated.result.ok ? "XMODEM_SUCCESS" : "XMODEM_FAILED",
                port: targetPort,
                transfer: gated.result,
                auditSeq: gated.auditRecord.seq,
                auditHash: gated.auditRecord.hash.slice(0, 16),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 11. serial_send_file (Chunked raw binary/HEX streaming)
  server.tool(
    "serial_send_file",
    "Stream a raw firmware or data file in chunks over UART with configurable inter-chunk delay. Guardrail-gated.",
    {
      port: z.string().optional().describe(PORT_HINT),
      filePath: z.string().optional(),
      content: z.string().optional(),
      fileName: z.string().optional().default("payload.bin"),
      chunkSize: z.number().int().min(64).max(65536).optional().default(4096),
      chunkDelayMs: z.number().int().min(0).max(1000).optional().default(10),
      waitForApprovalMs: z.number().int().min(0).max(300000).optional(),
    },
    async (args) => {
      const r = resolveTarget(args.port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      const targetPort = r.session.port;
      const buf = args.filePath ? await readFile(args.filePath) : Buffer.from(args.content ?? "", "utf-8");

      const gated = await policy.gateAndExecute({
        port: targetPort,
        tool: "serial_send_file",
        commandPreview: `RAW_STREAM ${args.fileName} (${buf.length} B)`,
        args: { port: targetPort, fileName: args.fileName, bytes: buf.length },
        firmwareBuffer: buf,
        firmwareName: args.fileName,
        waitForHumanMs: args.waitForApprovalMs ?? defaultWaitMs,
        execute: async () => {
          const t0 = Date.now();
          for (let off = 0; off < buf.length; off += args.chunkSize) {
            await r.session.writeBuffer(buf.subarray(off, off + args.chunkSize));
            if (args.chunkDelayMs > 0 && off + args.chunkSize < buf.length) {
              await new Promise((res) => setTimeout(res, args.chunkDelayMs));
            }
          }
          return { sentBytes: buf.length, elapsedMs: Date.now() - t0 };
        },
      });

      if (gated.status !== "executed") {
        return { isError: gated.status === "blocked", content: [{ type: "text", text: JSON.stringify(gated, null, 2) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify({ status: "OK", port: targetPort, ...gated.result }, null, 2) }] };
    }
  );

  // 12. get_hardware_telemetry (Live 4Hz waveform + physical pin/sensor snapshot)
  server.tool(
    "get_hardware_telemetry",
    "Read structured physical sensor telemetry (temperature, voltage, current, pressure PSI, PWM, servo angle, GPIO write-protect switch, OLED lines) and recent oscilloscope waveform samples.",
    {
      port: z.string().optional().describe(PORT_HINT),
      sampleCount: z.number().int().min(1).max(120).optional().default(20),
    },
    async ({ port, sampleCount }) => {
      const r = resolveTarget(port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      const targetPort = r.session.port;
      const boardSnap = hwBus.getBoard(targetPort)?.getSnapshot() ?? null;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                port: targetPort,
                snapshot: boardSnap,
                waveformSamples: r.session.telemetryHistory.slice(-sampleCount),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 13. list_guardrail_policies (Agent introspection into safety envelope & pending HITL queue)
  server.tool(
    "list_guardrail_policies",
    "Inspect active hardware safety rules, write-storm circuit breaker status, and pending Human-in-the-Loop approval requests.",
    {},
    async () => {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                rules: policy.getRules(),
                circuitBreakers: policy.getCircuitBreakerStatus(),
                pendingApprovals: policy.getPending(),
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 14. verify_audit_chain (Cryptographic SHA-256 hash-chain verification)
  server.tool(
    "verify_audit_chain",
    "Verify cryptographic SHA-256 hash-chain integrity across all recorded hardware tool calls and human approval decisions.",
    {},
    async () => {
      const report = policy.audit.verifyIntegrity();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ integrity: report, stats: policy.audit.getStats() }, null, 2),
          },
        ],
      };
    }
  );

  // 15. modbus_rtu_transfer (IEEE CRC-16/MODBUS Binary Frame Builder & Guardrail-Gated Executor)
  server.tool(
    "modbus_rtu_transfer",
    "Construct an IEEE CRC-16 verified binary Modbus RTU frame (FC 03 Read Holding Regs, FC 05 Write Single Coil, FC 06 Write Single Register) and transmit over RS-485/UART under YAML Hardware Guardrails.",
    {
      port: z.string().optional().default("SIM://MODBUS-PLC-NODE01").describe(PORT_HINT),
      slaveId: z.number().int().min(1).max(247).optional().default(1),
      functionCode: z.number().int().describe("Modbus Function Code: 3 (Read Holding Regs), 5 (Write Single Coil), 6 (Write Single Holding Reg)"),
      address: z.number().int().min(0).max(65535).describe("0-based Modbus address (e.g. 0=40001 Pressure, 1=40002 ValveServo, 2=40003 TripCoil, 4=40005 FanPWM)"),
      valueOrCount: z.number().int().min(0).max(65535).describe("Register count (for FC 03) or 16-bit register/coil value (for FC 05: 65280=ON, 0=OFF; for FC 06: 0..65535)"),
      waitForApprovalMs: z.number().int().min(0).max(300000).optional(),
    },
    async (args) => {
      const r = resolveTarget(args.port);
      if (!r.ok) return { isError: true, content: [{ type: "text", text: r.error }] };
      const targetPort = r.session.port;

      const frame = buildModbusRtuFrame([
        args.slaveId,
        args.functionCode,
        (args.address >> 8) & 0xff,
        args.address & 0xff,
        (args.valueOrCount >> 8) & 0xff,
        args.valueOrCount & 0xff,
      ]);
      const hexFrame = [...frame].map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");

      const gated = await policy.gateAndExecute({
        port: targetPort,
        tool: "modbus_rtu_transfer",
        commandPreview: `MODBUS_RTU [FC=0x${args.functionCode.toString(16).padStart(2, "0")} REG=${40001 + args.address} VAL=${args.valueOrCount}] (${hexFrame})`,
        args: { ...args, port: targetPort, hexFrame },
        commandText: hexFrame,
        waitForHumanMs: args.waitForApprovalMs ?? defaultWaitMs,
        execute: () => r.session.send(hexFrame, "\r\n", 2500, { responseMode: "line" }),
      });

      if (gated.status === "blocked") {
        upstreamProxy?.recordTraffic({
          source: "builtin",
          upstreamId: targetPort,
          tool: "modbus_rtu_transfer",
          callerRole,
          argsPreview: hexFrame,
          verdict: "BLOCKED",
          ruleId: gated.verdict.ruleId,
          latencyMs: gated.auditRecord.latencyMs,
          xpiaFlagged: false,
          responsePreview: gated.verdict.summary,
        });
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "GUARDRAIL_BLOCKED",
                  port: targetPort,
                  hexFrame,
                  ruleId: gated.verdict.ruleId,
                  reason: gated.verdict.summary,
                  details: gated.verdict.details,
                },
                null,
                2
              ),
            },
          ],
        };
      }
      if (gated.status === "pending_token") {
        upstreamProxy?.recordTraffic({
          source: "builtin",
          upstreamId: targetPort,
          tool: "modbus_rtu_transfer",
          callerRole,
          argsPreview: hexFrame,
          verdict: "HITL",
          ruleId: gated.request.ruleId,
          latencyMs: 0,
          xpiaFlagged: false,
          responsePreview: gated.request.summary,
        });
        return { content: [{ type: "text", text: JSON.stringify({ status: "PENDING_HUMAN_APPROVAL", request: gated.request }, null, 2) }] };
      }
      upstreamProxy?.recordTraffic({
        source: "builtin",
        upstreamId: targetPort,
        tool: "modbus_rtu_transfer",
        callerRole,
        argsPreview: hexFrame,
        verdict: "ALLOW",
        ruleId: gated.auditRecord.ruleId,
        latencyMs: gated.auditRecord.latencyMs,
        xpiaFlagged: false,
        responsePreview: String(gated.result),
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: "MODBUS_RTU_OK",
                port: targetPort,
                txHex: hexFrame,
                rxReply: gated.result,
                auditSeq: gated.auditRecord.seq,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // ---- Enterprise OT / SCADA Semantic Asset Tools (ThingsBoard / FUXA / IEC 62443 Layer) ----
  if (fieldbus) {
    // 16. list_industrial_assets
    server.tool(
      "list_industrial_assets",
      "List onboarded enterprise industrial PLC/SCADA assets (Modbus TCP / Modbus RTU), their IEC 62443 security zones, online fieldbus status, poll latency, and active ISA-18.2 alarms.",
      {},
      async () => {
        const snaps = Object.values(fieldbus.getAllSnapshots()).map((s) => ({
          id: s.asset.id,
          name: s.asset.name,
          vendorModel: s.asset.vendorModel,
          zone: s.asset.zone,
          endpoint: `${s.asset.protocol}://${s.asset.host}:${s.asset.port} (unit ${s.asset.unitId})`,
          online: s.online,
          pollRttMs: s.lastPollRttMs,
          tagCount: s.tags.length,
          activeAlarms: s.activeAlarms,
        }));
        return { content: [{ type: "text", text: JSON.stringify({ callerRole, assets: snaps }, null, 2) }] };
      }
    );

    // 17. read_asset_tags
    server.tool(
      "read_asset_tags",
      "Read live scaled engineering tags (°C, bar, m³/h, Hz, kW, %) and register operating bounds ([min..max], maxStepDelta slew limit) from an onboarded industrial PLC asset.",
      {
        assetId: z.string().optional().default("PLANT-CHILLER-01").describe("Asset ID (e.g. PLANT-CHILLER-01)"),
      },
      async ({ assetId }) => {
        const snaps = fieldbus.getAllSnapshots();
        const snap = snaps[assetId];
        if (!snap) {
          return { isError: true, content: [{ type: "text", text: `Asset '${assetId}' not found.` }] };
        }
        return { content: [{ type: "text", text: JSON.stringify(snap, null, 2) }] };
      }
    );

    // 18. simulate_tag_impact (60-Second Pre-Execution Digital Twin What-If Forecast!)
    server.tool(
      "simulate_tag_impact",
      "Run a non-destructive 60-second Pre-Execution Digital Twin thermodynamic & hydraulic forecast on a proposed PLC tag change BEFORE writing to physical hardware.",
      {
        assetId: z.string().optional().default("PLANT-CHILLER-01"),
        tagKey: z.string().describe("Target RW tag key (e.g. vfd_pump_freq_hz, bypass_valve_opening_pct, supply_temp_setpoint_c, main_chiller_run_coil)"),
        proposedValue: z.union([z.number(), z.boolean()]).describe("Proposed engineering value to simulate"),
      },
      async ({ assetId, tagKey, proposedValue }) => {
        const report = fieldbus.simulateTagWrite(assetId, tagKey, proposedValue);
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      }
    );

    // 19. write_asset_tag (Guarded Enterprise PLC Setpoint Write over real IEEE Modbus TCP!)
    server.tool(
      "write_asset_tag",
      "Write a scaled engineering setpoint or coil state to an industrial PLC asset. Enforces IEC 62443 RBAC, operating range, maxStepDelta slew-rate clamping, 60s Pre-Execution Digital Twin validation, and Feishu/DingTalk HITL supervisor sign-off.",
      {
        assetId: z.string().optional().default("PLANT-CHILLER-01"),
        tagKey: z.string().describe("Writable tag key (e.g. vfd_pump_freq_hz, supply_temp_setpoint_c, bypass_valve_opening_pct, main_chiller_run_coil)"),
        value: z.union([z.number(), z.boolean()]).describe("Target engineering value (scaled automatically to raw 16-bit Modbus word)"),
        waitForApprovalMs: z.number().int().min(0).max(300000).optional(),
      },
      async ({ assetId, tagKey, value, waitForApprovalMs }) => {
        const t0 = performance.now();
        const assetSnap = fieldbus.getAllSnapshots()[assetId];
        const targetZone = assetSnap?.asset.zone ?? assetId;
        if (!isZoneAllowed(targetZone) && !isZoneAllowed(assetId)) {
          const msg = `IEC 62443 RBAC Zone Scope Violation: Key allowedZones=[${allowedZones.join(",")}] cannot mutate asset '${assetId}' in zone '${targetZone}'.`;
          upstreamProxy?.recordTraffic({
            source: "builtin",
            upstreamId: assetId,
            tool: "write_asset_tag",
            callerRole,
            argsPreview: `${tagKey}=${String(value)}`,
            verdict: "BLOCKED",
            ruleId: "IEC62443_ZONE_SCOPE_DENIED",
            latencyMs: Number((performance.now() - t0).toFixed(1)),
            xpiaFlagged: false,
            responsePreview: msg,
          });
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify({ status: "ENTERPRISE_GUARD_REJECTED", ruleId: "IEC62443_ZONE_SCOPE_DENIED", reason: msg }, null, 2) }],
          };
        }

        const res = await fieldbus.writeAssetTag({
          assetId,
          tagKey,
          value,
          role: callerRole,
          waitForApprovalMs,
          webUrl,
        });
        const elapsed = Number((performance.now() - t0).toFixed(1));
        const verdict = res.ok ? "ALLOW" : res.stage === "HITL_DENIED" ? "HITL" : "BLOCKED";
        const ruleId = res.ok ? "ASSET_TAG_COMMITTED" : `PLC_${res.stage}`;
        const respPreview = res.ok ? `PLC_WRITE_COMMITTED (${String(res.newValue)})` : res.reason;
        upstreamProxy?.recordTraffic({
          source: "builtin",
          upstreamId: assetId,
          tool: "write_asset_tag",
          callerRole,
          argsPreview: `${tagKey}=${String(value)}`,
          verdict,
          ruleId,
          latencyMs: elapsed,
          xpiaFlagged: false,
          responsePreview: respPreview,
        });
        if (!res.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify({ status: "ENTERPRISE_GUARD_REJECTED", ...res }, null, 2) }],
          };
        }
        return {
          content: [{ type: "text", text: JSON.stringify({ status: "PLC_WRITE_COMMITTED", ...res }, null, 2) }],
        };
      }
    );
  }

  // ---- Hardware Datasheet & PLC Register Manual RAG Tools (20 & 21) ----
  server.tool(
    "list_hardware_manuals",
    "List uploaded hardware datasheets, PLC register maps, and Modbus manuals indexed in the local SQLite FTS5 knowledge base.",
    {},
    async () => {
      const manuals = manualRag?.listManuals() ?? [];
      return {
        content: [{ type: "text", text: JSON.stringify({ count: manuals.length, manuals }, null, 2) }],
      };
    }
  );

  server.tool(
    "search_hardware_manual",
    "Search uploaded PDF/Markdown hardware datasheets and PLC register manuals using BM25 full-text + CJK hybrid retrieval before issuing hardware commands.",
    {
      query: z.string().describe("Register name, error code, or technical keyword (e.g. 'USART1_CR1', '40002', '过压保护')"),
      manualId: z.string().optional().describe("Optional manual ID filter"),
      limit: z.number().int().min(1).max(15).optional().default(5),
    },
    async ({ query, manualId, limit }) => {
      const t0 = performance.now();
      const hits = manualRag?.search(query, { manualId, limit }) ?? [];
      upstreamProxy?.recordTraffic({
        source: "builtin",
        upstreamId: "manual-rag",
        tool: "search_hardware_manual",
        callerRole,
        argsPreview: query,
        verdict: "ALLOW",
        ruleId: "FTS5_BM25_RETRIEVAL",
        latencyMs: Number((performance.now() - t0).toFixed(1)),
        xpiaFlagged: false,
        responsePreview: `${hits.length} hit(s)`,
      });
      return {
        content: [{ type: "text", text: JSON.stringify({ query, hitCount: hits.length, hits }, null, 2) }],
      };
    }
  );

  // ---- Universal Transparent Upstream MCP Reverse Proxy Tools ----
  if (upstreamProxy) {
    for (const proxied of upstreamProxy.getAllProxiedTools()) {
      const schemaProps =
        proxied.inputSchema && typeof proxied.inputSchema.properties === "object" && proxied.inputSchema.properties !== null
          ? (proxied.inputSchema.properties as Record<string, unknown>)
          : {};
      const zodShape: Record<string, z.ZodTypeAny> = {};
      for (const propName of Object.keys(schemaProps)) {
        zodShape[propName] = z.any().optional().describe(`Proxied parameter '${propName}' for ${proxied.originalName}`);
      }

      server.tool(
        proxied.proxiedName,
        proxied.description,
        zodShape,
        async (rawArgs) => {
          const t0 = performance.now();
          const argsObj = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
          const portLabel = `UPSTREAM://${proxied.upstreamId}`;
          const commandText = JSON.stringify(argsObj);

          if (callerRole === "observer") {
            const msg = `IEC 62443 RBAC Violation: Role 'observer' cannot invoke proxied upstream tool '${proxied.proxiedName}'.`;
            upstreamProxy.recordTraffic({
              source: "upstream",
              upstreamId: proxied.upstreamId,
              tool: proxied.proxiedName,
              callerRole,
              argsPreview: commandText,
              verdict: "BLOCKED",
              ruleId: "IEC62443_RBAC_OBSERVER_READONLY",
              latencyMs: Number((performance.now() - t0).toFixed(1)),
              xpiaFlagged: false,
              responsePreview: msg,
            });
            return { isError: true, content: [{ type: "text", text: msg }] };
          }

          if (!isZoneAllowed(proxied.upstreamId)) {
            const msg = `IEC 62443 RBAC Zone Scope Violation: Key allowedZones=[${allowedZones.join(",")}] cannot invoke upstream '${proxied.upstreamId}'.`;
            upstreamProxy.recordTraffic({
              source: "upstream",
              upstreamId: proxied.upstreamId,
              tool: proxied.proxiedName,
              callerRole,
              argsPreview: commandText,
              verdict: "BLOCKED",
              ruleId: "IEC62443_ZONE_SCOPE_DENIED",
              latencyMs: Number((performance.now() - t0).toFixed(1)),
              xpiaFlagged: false,
              responsePreview: msg,
            });
            return { isError: true, content: [{ type: "text", text: msg }] };
          }

          const gated = await policy.gateAndExecute({
            port: portLabel,
            tool: proxied.proxiedName,
            commandPreview: `${proxied.originalName}(${commandText.slice(0, 140)})`,
            args: argsObj,
            commandText,
            waitForHumanMs: defaultWaitMs,
            execute: () => upstreamProxy.callUpstreamTool(proxied.upstreamId, proxied.originalName, argsObj),
          });

          const elapsed = Number((performance.now() - t0).toFixed(1));

          if (gated.status === "blocked") {
            upstreamProxy.recordTraffic({
              source: "upstream",
              upstreamId: proxied.upstreamId,
              tool: proxied.proxiedName,
              callerRole,
              argsPreview: commandText,
              verdict: "BLOCKED",
              ruleId: gated.verdict.ruleId,
              latencyMs: elapsed,
              xpiaFlagged: false,
              responsePreview: gated.verdict.summary,
            });
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      status: "GUARDRAIL_BLOCKED",
                      upstream: proxied.upstreamId,
                      tool: proxied.proxiedName,
                      ruleId: gated.verdict.ruleId,
                      reason: gated.verdict.summary,
                      auditSeq: gated.auditRecord.seq,
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          if (gated.status === "pending_token") {
            upstreamProxy.recordTraffic({
              source: "upstream",
              upstreamId: proxied.upstreamId,
              tool: proxied.proxiedName,
              callerRole,
              argsPreview: commandText,
              verdict: "HITL",
              ruleId: gated.request.ruleId,
              latencyMs: elapsed,
              xpiaFlagged: false,
              responsePreview: gated.request.summary,
            });
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ status: "PENDING_HUMAN_APPROVAL", request: gated.request }, null, 2),
                },
              ],
            };
          }

          const scan = sanitizeDeviceOutput(portLabel, proxied.proxiedName, gated.result.text);
          upstreamProxy.recordTraffic({
            source: "upstream",
            upstreamId: proxied.upstreamId,
            tool: proxied.proxiedName,
            callerRole,
            argsPreview: commandText,
            verdict: gated.result.isError ? "ERROR" : scan.flagged ? "XPIA_REDACTED" : "ALLOW",
            ruleId: scan.flagged ? "XPIA_FIRMWARE_PROMPT_INJECTION" : gated.auditRecord.ruleId,
            latencyMs: elapsed,
            xpiaFlagged: scan.flagged,
            responsePreview: scan.sanitizedReply,
          });

          return {
            isError: gated.result.isError,
            content: [{ type: "text", text: scan.sanitizedReply }],
          };
        }
      );
    }
  }

  return server;
}
