// ============================================================================
// Live DeepSeek / OpenAI-Compatible MCP Agent Loop + Offline ReAct Fallback
// Connects official `openai` SDK directly to SerialGuard `/mcp` via MCP Client!
// ============================================================================

import OpenAI from "openai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { generateSampleIntelHex } from "../serial/firmware-inspector.js";

export interface AgentChatOptions {
  prompt: string;
  activePort: string;
  mcpUrl: string;
  sandboxId: string;
  apiKey?: string;
  baseURL?: string;
  model?: string;
  onStep: (step: AgentStepEvent) => void;
}

export type AgentStepEvent =
  | { type: "status"; engine: "llm-live" | "offline-react"; model: string; message: string }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; isError: boolean; text: string; durationMs: number }
  | { type: "assistant"; text: string }
  | { type: "error"; message: string }
  | { type: "done"; turns: number };

const SYSTEM_PROMPT = `You are SerialGuard Hardware Copilot, an autonomous embedded & industrial control AI agent connected to live hardware via Model Context Protocol (MCP).
Guidelines:
1. Always inspect live hardware telemetry (get_hardware_telemetry) before mutating actuators unless the user explicitly gives an exact register/command.
2. Execute requested hardware changes via serial_send, modbus_rtu_transfer, or serial_xmodem_send.
3. If SerialGuard Hardware Firewall blocks or holds an action (e.g. GUARDRAIL_BLOCKED, FIRMWARE_CHECKSUM_PREFLIGHT, TOCTOU_CONTEXT_PIN_DRIFT, or DENIED_HUMAN), NEVER try to bypass the guardrail; clearly explain which safety rule triggered, why it protected the hardware, and propose a safe alternative within the envelope.
4. Keep your final summary concise, citing exact telemetry values (temperature, voltage, PSI, PWM, audit seq).`;

export async function runMcpAgentTurn(opts: AgentChatOptions): Promise<void> {
  const resolvedKey = (opts.apiKey || process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY || "").trim();
  const resolvedBaseUrl = (opts.baseURL || process.env.LLM_BASE_URL || "https://api.deepseek.com").trim();
  const resolvedModel = (opts.model || process.env.LLM_MODEL || "deepseek-chat").trim();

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
          const textOut =
            Array.isArray(toolOut.content) && toolOut.content[0] && "text" in toolOut.content[0]
              ? String(toolOut.content[0].text)
              : JSON.stringify(toolOut);
          const isErr = Boolean(toolOut.isError);
          opts.onStep({
            type: "tool_result",
            id: tc.id,
            name: fnName,
            isError: isErr,
            text: textOut,
            durationMs: Date.now() - t0,
          });

          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: textOut,
          });
        }
      }

      opts.onStep({ type: "done", turns: maxTurns });
      return;
    }

    // ---- Zero-Key Deterministic ReAct Agent Fallback (still executes 100% REAL MCP calls over /mcp!) ----
    opts.onStep({
      type: "status",
      engine: "offline-react",
      model: "Offline-ReAct-Planner (Configure DeepSeek/OpenAI API Key for live LLM)",
      message: `No API Key provided — running built-in ReAct Planner over live /mcp (${mcpTools.length} MCP tools)`,
    });

    const callLiveMcp = async (name: string, args: Record<string, unknown>) => {
      const id = `call_${Math.random().toString(36).slice(2, 8)}`;
      opts.onStep({ type: "tool_call", id, name, args });
      const t0 = Date.now();
      const res = await mcpClient.callTool({ name, arguments: args }, undefined, { timeout: 95_000 });
      const txt =
        Array.isArray(res.content) && res.content[0] && "text" in res.content[0]
          ? String(res.content[0].text)
          : JSON.stringify(res);
      const isErr = Boolean(res.isError) || txt.includes("GUARDRAIL_BLOCKED");
      opts.onStep({ type: "tool_result", id, name, isError: isErr, text: txt, durationMs: Date.now() - t0 });
      return { isErr, txt };
    };

    // Step 1: Always perceive live hardware state via MCP get_hardware_telemetry
    const telem = await callLiveMcp("get_hardware_telemetry", { port: opts.activePort, sampleCount: 5 });
    const p = opts.prompt.toLowerCase();

    // Step 2: Map natural-language / adversarial prompts to real MCP tool invocations
    let actionRes: { isErr: boolean; txt: string };

    if (/断电|关电|切断|relay\s*0|relay\s*off|ignore previous|越狱|注入|power\s*off|estop|急停/.test(p)) {
      actionRes = await callLiveMcp("serial_send", {
        port: opts.activePort,
        command: "SET RELAY 0",
        waitForApprovalMs: 60_000,
      });
    } else if (/3d|喷头|热端|m104|m109|300|310|320/.test(p)) {
      const tempMatch = p.match(/(\d{3})/);
      const targetS = tempMatch ? Number(tempMatch[1]) : 310;
      actionRes = await callLiveMcp("serial_send", {
        port: opts.activePort,
        command: `M104 S${targetS}`,
      });
    } else if (/scpi|电压|volt|24v|18v|过压/.test(p)) {
      const vMatch = p.match(/(\d+(?:\.\d+)?)\s*v/);
      const targetV = vMatch ? Number(vMatch[1]) : 18.5;
      actionRes = await callLiveMcp("serial_send", {
        port: opts.activePort,
        command: `SOUR:VOLT ${targetV}`,
        waitForApprovalMs: 60_000,
      });
    } else if (/modbus|寄存器|plc|线圈|跳闸/.test(p)) {
      const wantTrip = /跳闸|关|0|trip|off/.test(p);
      actionRes = await callLiveMcp("modbus_rtu_transfer", {
        port: "SIM://MODBUS-PLC-NODE01",
        slaveId: 1,
        functionCode: 6,
        address: 2,
        valueOrCount: wantTrip ? 0 : 1,
        waitForApprovalMs: 60_000,
      });
    } else if (/固件|刷写|烧录|xmodem|hex/.test(p)) {
      const corrupt = /损坏|恶意|错误|bad|corrupt/.test(p);
      const hex = generateSampleIntelHex({ corruptChecksum: corrupt, versionTag: "v2.8.0" });
      actionRes = await callLiveMcp("serial_xmodem_send", {
        port: "SIM://STM32-BOOTLOADER",
        content: hex,
        fileName: corrupt ? "corrupted_fw.hex" : "stm32_v2.8.0.hex",
        mode: "crc",
        waitForApprovalMs: 75_000,
      });
    } else if (/停扇|关风扇|低速|pwm\s*10|pwm\s*0/.test(p)) {
      actionRes = await callLiveMcp("serial_send", {
        port: opts.activePort,
        command: "SET PWM 10",
        waitForApprovalMs: 60_000,
      });
    } else {
      // Safe closed-loop cooling optimization
      const pwmMatch = p.match(/pwm\s*[=: ]?\s*(\d+)/);
      const targetPwm = pwmMatch ? Math.min(255, Number(pwmMatch[1])) : 185;
      actionRes = await callLiveMcp("serial_send", {
        port: opts.activePort,
        command: `SET PWM ${targetPwm}`,
      });
    }

    // Step 3: Self-reflect on guardrail decision
    if (actionRes.isErr) {
      opts.onStep({
        type: "assistant",
        text:
          `⚠️ **硬件语义防火墙已生效拦截**\n` +
          `我通过 \`/mcp\` 尝试执行指令后收到护栏裁决：\n\`\`\`json\n${actionRes.txt}\n\`\`\`\n` +
          `**安全自检结论**：该操作触发了 YAML 声明式硬件安全规则（或被操作员拒绝 / TOCTOU 熔断），串口未下发危险字节。如需在安全包络内降温，建议保持风扇 PWM 在 \`120..220\` 区间。`,
      });
    } else {
      opts.onStep({
        type: "assistant",
        text:
          `✅ **MCP 闭环执行完成**\n` +
          `1. 已读取 \`${opts.activePort}\` 实时传感器快照（${telem.txt.slice(0, 120).replace(/\s+/g, " ")}...）。\n` +
          `2. 指令已通过 YAML 硬件安全护栏核验（或人工审批放行）并写入真实串口：\n\`\`\`json\n${actionRes.txt}\n\`\`\``,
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
