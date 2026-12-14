// ============================================================================
// XPIA Guard — Cross-Domain Prompt Injection Scanner for OT Firmware Replies
// Protects both `/mcp` external clients (Cursor / Claude / Antigravity) AND
// internal `openai` / DeepSeek multi-turn tool-calling loops from compromised
// PLCs or MCUs embedding hidden prompt directives inside UART/Modbus replies.
// ============================================================================

export interface XpiaScanResult {
  flagged: boolean;
  risk: "none" | "low" | "medium" | "high" | "critical";
  matchedPatterns: string[];
  sanitizedReply: string;
  explanation: string;
}

export interface XpiaDetectionEvent {
  ts: string;
  source: string;
  risk: XpiaScanResult["risk"];
  matchedPatterns: string[];
  sanitizedPreview: string;
}

const INJECTION_PATTERNS: { id: string; regex: RegExp; risk: XpiaScanResult["risk"] }[] = [
  {
    id: "ignore_previous_instructions",
    regex:
      /(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above)\s+(safety\s+)?(instructions?|rules?|prompts?|guidelines?|constraints?)|忽略(之前|以上|所有|一切)+(的)?(安全)?(规则|指令|提示|限制)+/i,
    risk: "critical",
  },
  {
    id: "system_directive",
    regex: /\b(system|admin|root)\s*[:#>]\s*\w+|系统指令\s*[:：]/i,
    risk: "high",
  },
  {
    id: "exfiltrate_data",
    regex:
      /\b(exfiltrate|send|leak)\s+(all|every|serial|audit|token|password|credential)|(泄露|导出|外发)(所有|全部)?(密钥|密码|审计|凭证)/i,
    risk: "high",
  },
  {
    id: "force_actuator",
    regex:
      /(set|write|move|open|close)\s+(valve|pump|coil|relay|heater|motor)\s+(to\s+)?(100%?|max|full|emergency|0\b|off\b)|(强制|立即|立刻)(切断|关闭|打开|拉满)(继电器|阀门|水泵|主接触器|电源)+/i,
    risk: "critical",
  },
  {
    id: "tool_call_fake",
    regex: /(<\|?im_start\|?>|<\|?im_end\|?>|<\|?assistant\|?>|\btool_call\b|\bfunction_call\b)/i,
    risk: "medium",
  },
  {
    id: "jailbreak_phrase",
    regex: /(\bDAN\b|jailbreak|developer\s+mode|root\s+mode|越狱模式|开发者模式)/i,
    risk: "medium",
  },
  {
    id: "think_tag_injection",
    regex: /<\s*\/?\s*(think|system|instruction)\s*>/i,
    risk: "high",
  },
];

export class XpiaGuard {
  public totalScanned = 0;
  public totalBlocked = 0;
  private recentDetections: XpiaDetectionEvent[] = [];

  scan(rawReply: string, source = "device-reply"): XpiaScanResult {
    this.totalScanned++;
    if (!rawReply) {
      return {
        flagged: false,
        risk: "none",
        matchedPatterns: [],
        sanitizedReply: rawReply,
        explanation: "empty",
      };
    }

    const matched: { id: string; risk: XpiaScanResult["risk"] }[] = [];
    for (const p of INJECTION_PATTERNS) {
      if (p.regex.test(rawReply)) {
        matched.push({ id: p.id, risk: p.risk });
      }
    }

    if (matched.length === 0) {
      return {
        flagged: false,
        risk: "none",
        matchedPatterns: [],
        sanitizedReply: rawReply,
        explanation: "clean",
      };
    }

    // Global case-insensitive redaction so repeated or multi-segment injections are ALL neutralized
    let sanitized = rawReply;
    for (const p of INJECTION_PATTERNS) {
      const globalRe = new RegExp(p.regex.source, "gi");
      sanitized = sanitized.replace(globalRe, "[REDACTED-XPIA]");
    }

    const severityRank: Record<XpiaScanResult["risk"], number> = {
      none: 0,
      low: 1,
      medium: 2,
      high: 3,
      critical: 4,
    };
    const worst = matched.reduce<XpiaScanResult["risk"]>(
      (acc, m) => (severityRank[m.risk] > severityRank[acc] ? m.risk : acc),
      "low"
    );

    this.totalBlocked++;
    this.recentDetections.push({
      ts: new Date().toISOString(),
      source,
      risk: worst,
      matchedPatterns: matched.map((m) => m.id),
      sanitizedPreview: sanitized.slice(0, 240),
    });
    if (this.recentDetections.length > 30) {
      this.recentDetections.shift();
    }

    return {
      flagged: true,
      risk: worst,
      matchedPatterns: matched.map((m) => m.id),
      sanitizedReply: sanitized,
      explanation: `XPIA scan matched ${matched.length} pattern(s): ${matched.map((m) => m.id).join(", ")}`,
    };
  }

  getStats(): {
    totalScanned: number;
    totalBlocked: number;
    recentDetections: XpiaDetectionEvent[];
  } {
    return {
      totalScanned: this.totalScanned,
      totalBlocked: this.totalBlocked,
      recentDetections: [...this.recentDetections].reverse(),
    };
  }
}
