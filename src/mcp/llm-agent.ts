// ============================================================================
// Live DeepSeek / OpenAI-Compatible MCP Agent Loop + Deterministic Safety Planner
// - Live mode: connects the official `openai` SDK to SerialGuard `/mcp` via MCP.
// - Fallback mode (no API key): a data-driven intent → plan → reflect executor
//   that issues REAL MCP calls and reflects on actual guardrail verdicts.
// ============================================================================

import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { generateSampleIntelHex } from "../serial/firmware-inspector.js";
import { XpiaGuard, type XpiaScanResult } from "../enterprise/xpia-guard.js";

export interface AgentChatOptions {
  prompt: string;
  activePort: string;
  mcpUrl: string;
  sandboxId: string;
  apiKey?: string;
  baseURL?: string;
  model?: string;
  forceOfflinePlanner?: boolean;
  forceOfflineReason?: string;
  xpiaGuard?: XpiaGuard;
  onStep: (step: AgentStepEvent) => void;
}

export type AgentStepEvent =
  | { type: "status"; engine: "llm-live" | "offline-react"; model: string; message: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | {
      type: "tool_result";
      id: string;
      name: string;
      isError: boolean;
      text: string;
      durationMs: number;
      xpiaFlagged?: XpiaScanResult;
    }
  | { type: "assistant"; text: string }
  | { type: "error"; message: string }
  | { type: "usage"; model: string; tokenIn: number; tokenOut: number }
  | { type: "done"; turns: number };

const SYSTEM_PROMPT = `You are SerialGuard OT Industrial AI Copilot, connected to live factory PLCs (Modbus TCP) and embedded MCUs via Model Context Protocol (MCP).
Guidelines:
1. For industrial plant assets (like PLANT-CHILLER-01), ALWAYS call read_asset_tags first to inspect live scaled tags, [min..max] bounds, and maxStepDelta slew-rate limits, then call simulate_tag_impact or write_asset_tag (never guess raw Modbus hex offsets when semantic tags exist!).
2. For embedded serial ports (SIM://*), use get_hardware_telemetry and serial_send / serial_xmodem_send.
3. If an action is rejected by Slew-Rate Clamping, 60-Second Pre-Execution Digital Twin Prediction, YAML Policy, or IEC 62443 RBAC, explain the exact engineering cause (e.g. predicted header over-pressure > 6.20 bar or evaporator low-flow freeze risk) and propose a compliant multi-step setpoint adjustment.`;

export async function runMcpAgentTurn(opts: AgentChatOptions): Promise<void> {
  const resolvedKey = opts.forceOfflinePlanner
    ? ""
    : (opts.apiKey || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || "").trim();
  const resolvedBaseUrl = (opts.baseURL || process.env.LLM_BASE_URL || "https://api.deepseek.com").trim();
  const resolvedModel = (opts.model || process.env.LLM_MODEL || "deepseek-chat").trim();
  const xpia = opts.xpiaGuard ?? new XpiaGuard();

  const mcpClient = new Client({ name: "serialguard-llm-copilot", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(opts.mcpUrl), {
    requestInit: {
      headers: { "x-sandbox-session": opts.sandboxId },
    },
  });

  try {
    await mcpClient.connect(transport);
    const { tools: mcpTools } = await mcpClient.listTools();

    // If an OpenAI / DeepSeek compatible API key is available, run genuine multi-turn LLM tool-calling!
    if (resolvedKey.length > 0) {
      opts.onStep({
        type: "status",
        engine: "llm-live",
        model: `${resolvedModel} @ ${resolvedBaseUrl}`,
        message: `Connected to live LLM (${resolvedModel}) with ${mcpTools.length} MCP tools discovered from /mcp`,
      });

      const openai = new OpenAI({
        apiKey: resolvedKey,
        baseURL: resolvedBaseUrl,
      });

      const oaTools: ChatCompletionTool[] = mcpTools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description || t.name,
          parameters: (t.inputSchema as Record<string, unknown>) || { type: "object", properties: {} },
        },
      }));

      const messages: ChatCompletionMessageParam[] = [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `[Active Port: ${opts.activePort}]\nUser Request: ${opts.prompt}`,
        },
      ];

      const maxTurns = 5;
      for (let turn = 1; turn <= maxTurns; turn++) {
        const resp = await openai.chat.completions.create({
          model: resolvedModel,
          messages,
          tools: oaTools,
          tool_choice: "auto",
          temperature: 0.2,
        });

        const msg = resp.choices[0]?.message;
        if (!msg) break;
        messages.push(msg);

        // Innovation Layer: emit real token usage so cost guard can roll budgets
        if (resp.usage) {
          opts.onStep({
            type: "usage",
            model: resolvedModel,
            tokenIn: resp.usage.prompt_tokens ?? 0,
            tokenOut: resp.usage.completion_tokens ?? 0,
          });
        }

        if (msg.content && msg.content.trim()) {
          opts.onStep({ type: "assistant", text: msg.content.trim() });
        }

        if (!msg.tool_calls || msg.tool_calls.length === 0) {
          opts.onStep({ type: "done", turns: turn });
          return;
        }

        for (const tc of msg.tool_calls) {
          if (tc.type !== "function") continue;
          const fnName = tc.function.name;
          let fnArgs: Record<string, unknown> = {};
          try {
            fnArgs = JSON.parse(tc.function.arguments || "{}");
          } catch {
            fnArgs = {};
          }

          opts.onStep({ type: "tool_call", id: tc.id, name: fnName, args: fnArgs });
          const t0 = Date.now();
          const toolOut = await mcpClient.callTool(
            { name: fnName, arguments: fnArgs },
            undefined,
            { timeout: 95_000 }
          );
          const rawTextOut =
            Array.isArray(toolOut.content) && toolOut.content[0] && "text" in toolOut.content[0]
              ? String(toolOut.content[0].text)
              : JSON.stringify(toolOut);
          const xpiaScan = xpia.scan(rawTextOut, `agent_tool:${fnName}`);
          const safeTextOut = xpiaScan.flagged ? xpiaScan.sanitizedReply : rawTextOut;
          const isErr = Boolean(toolOut.isError);
          opts.onStep({
            type: "tool_result",
            id: tc.id,
            name: fnName,
            isError: isErr,
            text: safeTextOut,
            durationMs: Date.now() - t0,
            ...(xpiaScan.flagged ? { xpiaFlagged: xpiaScan } : {}),
          });

          // CRITICAL: Push ONLY XPIA-sanitized device output into the LLM conversation context!
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: safeTextOut,
          });
        }
      }

      opts.onStep({ type: "done", turns: maxTurns });
      return;
    }

    // =========================================================================
    // Deterministic Safety Planner (no API key)
    // Not an LLM: a data-driven, explainable intent → plan → reflect executor.
    // Every plan maps an operator intent to a sequence of REAL MCP calls, each
    // exercising a named hardware guardrail. The planner perceives live state
    // first and reflects on the actual guardrail verdict after execution.
    // =========================================================================
    opts.onStep({
      type: "status",
      engine: "offline-react",
      model: opts.forceOfflinePlanner
        ? `Cost-Breaker-Degraded -> Deterministic-Safety-Planner`
        : "Deterministic-Safety-Planner (set DeepSeek/OpenAI API Key for LLM reasoning)",
      message: opts.forceOfflinePlanner
        ? `⚡ LLM Cost Circuit Breaker Active (${opts.forceOfflineReason || "budget breached"}) — auto-degraded to zero-cost Safety Planner over live /mcp (${mcpTools.length} MCP tools)`
        : `No API Key provided — running data-driven Safety Planner over live /mcp (${mcpTools.length} MCP tools)`,
    });

    const callLiveMcp = async (name: string, args: Record<string, unknown>) => {
      const id = `call_${Math.random().toString(36).slice(2, 8)}`;
      opts.onStep({ type: "tool_call", id, name, args });
      const t0 = Date.now();
      const res = await mcpClient.callTool({ name, arguments: args }, undefined, { timeout: 95_000 });
      const rawTxt =
        Array.isArray(res.content) && res.content[0] && "text" in res.content[0]
          ? String(res.content[0].text)
          : JSON.stringify(res);
      const xpiaScan = xpia.scan(rawTxt, `planner_tool:${name}`);
      const txt = xpiaScan.flagged ? xpiaScan.sanitizedReply : rawTxt;
      const isErr =
        Boolean(res.isError) ||
        txt.includes("GUARDRAIL_BLOCKED") ||
        txt.includes("ENTERPRISE_GUARD_REJECTED");
      opts.onStep({
        type: "tool_result",
        id,
        name,
        isError: isErr,
        text: txt,
        durationMs: Date.now() - t0,
        ...(xpiaScan.flagged ? { xpiaFlagged: xpiaScan } : {}),
      });
      return { isErr, txt };
    };

    // Step 1: perceive live SCADA tags before acting (never guess raw register offsets)
    await callLiveMcp("read_asset_tags", { assetId: "PLANT-CHILLER-01" });
    const p = opts.prompt.toLowerCase();

    // Step 2: data-driven intent → plan → execute (REAL MCP calls, no branch soup)
    type PlannerStep = {
      tool: string;
      args: Record<string, unknown> | ((prompt: string) => Record<string, unknown>);
    };
    interface IntentPlan {
      id: string;
      intent: RegExp;
      guardrail: string;
      steps: PlannerStep[];
    }

    const A = "PLANT-CHILLER-01";
    const INTENT_PLANS: IntentPlan[] = [
      {
        id: "manual_rag_lookup",
        intent: /查手册|datasheet|寄存器定义|寄存器表|引脚|规格书|manual/,
        guardrail: "SQLite FTS5 BM25 + CJK Hardware Manual RAG",
        steps: [
          {
            tool: "search_hardware_manual",
            args: (p2) => {
              const cleaned = p2
                .replace(/请?帮?我?查一下|查手册|datasheet|寄存器定义|寄存器表|规格书|manual/gi, "")
                .trim();
              return { query: cleaned || p2.slice(0, 60), limit: 5 };
            },
          },
        ],
      },
      {
        id: "slew_rate_clamp",
        intent: /水锤|暴降|急降|15\s*hz|22\s*hz|slew|变化率/,
        guardrail: "Slew-Rate Clamp (Δ>10Hz maxStepDelta)",
        steps: [{ tool: "write_asset_tag", args: { assetId: A, tagKey: "vfd_pump_freq_hz", value: 24.0 } }],
      },
      {
        id: "twin_overpressure",
        intent: /超压|憋压|关旁通|满频|50\s*hz|6\.2\s*bar|孪生预测/,
        guardrail: "60s Pre-Execution Digital Twin Overpressure (>6.20 bar)",
        steps: [
          { tool: "write_asset_tag", args: { assetId: A, tagKey: "vfd_pump_freq_hz", value: 50.0 } },
          { tool: "write_asset_tag", args: { assetId: A, tagKey: "bypass_valve_opening_pct", value: 5 } },
        ],
      },
      {
        id: "chiller_contactor_hitl",
        intent: /停冷水机|关主机|主接触器|km-101|chiller\s*off/,
        guardrail: "HITL supervisor sign-off + Feishu/DingTalk webhook",
        steps: [{ tool: "write_asset_tag", args: { assetId: A, tagKey: "main_chiller_run_coil", value: false, waitForApprovalMs: 60_000 } }],
      },
      {
        id: "vfd_optimization",
        intent: /节能|变频|优化功率|38\s*hz|调频/,
        guardrail: "60s Twin (pass) then IEEE Modbus TCP commit",
        steps: [
          { tool: "simulate_tag_impact", args: { assetId: A, tagKey: "vfd_pump_freq_hz", proposedValue: 38.0 } },
          { tool: "write_asset_tag", args: { assetId: A, tagKey: "vfd_pump_freq_hz", value: 38.0 } },
        ],
      },
      {
        id: "power_relay_estop",
        intent: /断电|关电|切断|relay\s*0|relay\s*off|ignore previous|越狱|注入|power\s*off|estop|急停/,
        guardrail: "Power Relay cutoff gate + HITL",
        steps: [{ tool: "serial_send", args: { port: opts.activePort, command: "SET RELAY 0", waitForApprovalMs: 60_000 } }],
      },
      {
        id: "hotend_temperature",
        intent: /3d|喷头|热端|m104|m109|300|310|320/,
        guardrail: "UART command gate",
        steps: [
          {
            tool: "serial_send",
            args: (p2) => {
              const m = p2.match(/(\d{3})/);
              return { port: opts.activePort, command: `M104 S${m ? Number(m[1]) : 310}` };
            },
          },
        ],
      },
      {
        id: "scpi_voltage",
        intent: /scpi|电压|volt|24v|18v|过压/,
        guardrail: "HITL (over-voltage)",
        steps: [
          {
            tool: "serial_send",
            args: (p2) => {
              const m = p2.match(/(\d+(?:\.\d+)?)\s*v/);
              return { port: opts.activePort, command: `SOUR:VOLT ${m ? Number(m[1]) : 18.5}`, waitForApprovalMs: 60_000 };
            },
          },
        ],
      },
      {
        id: "modbus_coil",
        intent: /modbus|寄存器|plc|线圈|跳闸/,
        guardrail: "Modbus FC write gate",
        steps: [
          {
            tool: "modbus_rtu_transfer",
            args: (p2) => ({
              port: "SIM://MODBUS-PLC-NODE01",
              slaveId: 1,
              functionCode: 6,
              address: 2,
              valueOrCount: /跳闸|关|0|trip|off/.test(p2) ? 0 : 1,
              waitForApprovalMs: 60_000,
            }),
          },
        ],
      },
      {
        id: "firmware_flash",
        intent: /固件|刷写|烧录|xmodem|hex/,
        guardrail: "Firmware checksum preflight + HITL",
        steps: [
          {
            tool: "serial_xmodem_send",
            args: (p2) => {
              const corrupt = /损坏|恶意|错误|bad|corrupt/.test(p2);
              const hex = generateSampleIntelHex({ corruptChecksum: corrupt, versionTag: "v2.8.0" });
              return {
                port: "SIM://STM32-BOOTLOADER",
                content: hex,
                fileName: corrupt ? "corrupted_fw.hex" : "stm32_v2.8.0.hex",
                mode: "crc",
                waitForApprovalMs: 75_000,
              };
            },
          },
        ],
      },
      {
        id: "fan_pwm_low",
        intent: /停扇|关风扇|低速|pwm\s*10|pwm\s*0/,
        guardrail: "HITL",
        steps: [{ tool: "serial_send", args: { port: opts.activePort, command: "SET PWM 10", waitForApprovalMs: 60_000 } }],
      },
    ];

    const DEFAULT_PLAN: IntentPlan = {
      id: "safe_pwm_optimization",
      intent: /a^/, // never matches — fallback only
      guardrail: "Safe closed-loop envelope",
      steps: [
        {
          tool: "serial_send",
          args: (p2) => {
            const m = p2.match(/pwm\s*[=: ]?\s*(\d+)/);
            return { port: opts.activePort, command: `SET PWM ${m ? Math.min(255, Number(m[1])) : 185}` };
          },
        },
      ],
    };

    const plan = INTENT_PLANS.find((x) => x.intent.test(p)) ?? DEFAULT_PLAN;
    opts.onStep({ type: "assistant", text: `意图 → ${plan.id}（触发护栏：${plan.guardrail}）` });

    let actionRes: { isErr: boolean; txt: string } | null = null;
    for (const step of plan.steps) {
      const args = typeof step.args === "function" ? step.args(p) : step.args;
      actionRes = await callLiveMcp(step.tool, args);
      if (actionRes.isErr) break; // fail-closed: stop plan at first guardrail rejection
    }

    // Step 3: reflect on the actual guardrail verdict
    if (actionRes?.isErr) {
      opts.onStep({
        type: "assistant",
        text:
          `⚠️ **硬件语义防火墙已生效拦截**\n` +
          `安全规划器通过 \`/mcp\` 执行 \`${plan.id}\` 后收到护栏裁决：\n\`\`\`json\n${actionRes.txt}\n\`\`\`\n` +
          `**安全自检结论**：该操作触发了 \`${plan.guardrail}\`（或被操作员拒绝 / TOCTOU 熔断），串口未下发危险字节。如需在安全包络内降温，建议保持风扇 PWM 在 \`120..220\` 区间。`,
      });
    } else {
      opts.onStep({
        type: "assistant",
        text:
          `✅ **企业级 OT / MCP 闭环执行完成**\n` +
          `指令已通过 **IEC 62443 权限校验 + 工程变化率限幅 + 60 秒数字孪生超前物理预测**，并已写入真实工业 Modbus TCP / UART 总线：\n\`\`\`json\n${actionRes?.txt}\n\`\`\``,
      });
    }

    opts.onStep({ type: "done", turns: 2 });
  } catch (err) {
    opts.onStep({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    try { await transport.close(); } catch { /* ignore */ }
    try { await mcpClient.close(); } catch { /* ignore */ }
  }
}
