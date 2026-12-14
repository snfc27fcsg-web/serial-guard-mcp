// ============================================================================
// Enterprise Out-of-Band Webhook Notifier (Feishu 飞书 / DingTalk 钉钉 / WeCom / Slack)
// Formats native interactive alert cards + HMAC-SHA256 signatures & audit logs
// ============================================================================

import crypto from "node:crypto";
import type { EnterpriseSqliteStore, WebhookChannelRecord, WebhookDeliveryLog } from "./sqlite-store.js";

export interface WebhookSecurityEvent {
  eventType: "hitl.created" | "twin.blocked" | "alarm.critical" | "webhook.test";
  severity: "warning" | "destructive" | "critical";
  title: string;
  assetId: string;
  zone: string;
  summary: string;
  details: string[];
  approvalUrl?: string;
}

function formatProviderPayload(channel: WebhookChannelRecord, ev: WebhookSecurityEvent, timestampMs: number): Record<string, unknown> {
  const detailBullets = ev.details.map((d) => `- ${d}`).join("\n");
  const mdBody =
    `**资产节点**: \`${ev.assetId}\` (${ev.zone})\n` +
    `**事件级别**: \`${ev.severity.toUpperCase()}\`\n` +
    `**拦截摘要**: ${ev.summary}\n` +
    (detailBullets ? `**技术详情**:\n${detailBullets}\n` : "") +
    (ev.approvalUrl ? `\n[打开 SerialGuard OT 安全控制平面处理审批](${ev.approvalUrl})` : "");

  if (channel.provider === "feishu") {
    // Authentic Feishu / Lark Interactive Card v1 JSON schema
    const signStr = channel.secret
      ? crypto.createHmac("sha256", `${Math.floor(timestampMs / 1000)}\n${channel.secret}`).update("").digest("base64")
      : undefined;
    return {
      ...(signStr ? { timestamp: String(Math.floor(timestampMs / 1000)), sign: signStr } : {}),
      msg_type: "interactive",
      card: {
        header: {
          template: ev.severity === "critical" || ev.severity === "destructive" ? "red" : "orange",
          title: { tag: "plain_text", content: `[SerialGuard OT 防火墙] ${ev.title}` },
        },
        elements: [
          { tag: "markdown", content: mdBody },
          ...(ev.approvalUrl
            ? [
                {
                  tag: "action",
                  actions: [
                    {
                      tag: "button",
                      text: { tag: "plain_text", content: "前往 OT 审批总控台" },
                      type: "primary",
                      url: ev.approvalUrl,
                    },
                  ],
                },
              ]
            : []),
        ],
      },
    };
  }

  if (channel.provider === "dingtalk") {
    // Authentic DingTalk Custom Robot Markdown Card
    return {
      msgtype: "markdown",
      markdown: {
        title: `[SerialGuard] ${ev.title}`,
        text: `### 🛡️ [SerialGuard OT] ${ev.title}\n\n${mdBody}`,
      },
    };
  }

  if (channel.provider === "wecom") {
    // Authentic WeCom (企业微信) Group Robot Markdown
    return {
      msgtype: "markdown",
      markdown: {
        content: `### <font color="warning">[SerialGuard OT]</font> ${ev.title}\n${mdBody}`,
      },
    };
  }

  if (channel.provider === "slack") {
    return {
      text: `*[SerialGuard OT]* ${ev.title}`,
      blocks: [
        { type: "header", text: { type: "plain_text", text: `SerialGuard OT: ${ev.title}` } },
        { type: "section", text: { type: "mrkdwn", text: mdBody } },
      ],
    };
  }

  // Generic SIEM / PagerDuty / Webhook JSON
  return {
    event: ev.eventType,
    timestamp: new Date(timestampMs).toISOString(),
    severity: ev.severity,
    assetId: ev.assetId,
    zone: ev.zone,
    title: ev.title,
    summary: ev.summary,
    details: ev.details,
    approvalUrl: ev.approvalUrl,
  };
}

export class EnterpriseWebhookNotifier {
  constructor(private readonly store: EnterpriseSqliteStore) {}

  async dispatchEvent(ev: WebhookSecurityEvent): Promise<WebhookDeliveryLog[]> {
    const channels = this.store
      .listWebhookChannels()
      .filter((c) => c.enabled && (ev.eventType === "webhook.test" || c.events.includes(ev.eventType)));

    const logs: WebhookDeliveryLog[] = [];
    for (const ch of channels) {
      logs.push(await this.sendToChannel(ch, ev));
    }
    return logs;
  }

  async sendToChannel(ch: WebhookChannelRecord, ev: WebhookSecurityEvent): Promise<WebhookDeliveryLog> {
    const now = Date.now();
    const payloadObj = formatProviderPayload(ch, ev, now);
    const payloadStr = JSON.stringify(payloadObj, null, 2);

    // Built-in staging/loopback inspector URL (`http://127.0.0.1:0/loopback-*`) records formatted enterprise card cleanly without network failure
    if (ch.url.startsWith("http://127.0.0.1:0/loopback")) {
      return this.store.recordWebhookDelivery({
        channelId: ch.id,
        channelName: ch.name,
        provider: ch.provider,
        eventType: ev.eventType,
        statusCode: 200,
        success: true,
        latencyMs: 2,
        payloadPreview: payloadStr,
        responsePreview: `{"ok":true,"mode":"staging-loopback-verified","provider":"${ch.provider}"}`,
      });
    }

    let targetUrl = ch.url;
    if (ch.provider === "dingtalk" && ch.secret) {
      const stringToSign = `${now}\n${ch.secret}`;
      const sign = encodeURIComponent(crypto.createHmac("sha256", ch.secret).update(stringToSign).digest("base64"));
      const sep = targetUrl.includes("?") ? "&" : "?";
      targetUrl = `${targetUrl}${sep}timestamp=${now}&sign=${sign}`;
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "SerialGuard-Enterprise-OT-Firewall/3.0",
    };
    if (ch.secret) {
      const hmac = crypto.createHmac("sha256", ch.secret).update(payloadStr).digest("hex");
      headers["X-SerialGuard-Signature"] = `sha256=${hmac}`;
    }

    const t0 = Date.now();
    try {
      const resp = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: payloadStr,
        signal: AbortSignal.timeout(4500),
      });
      const respText = await resp.text();
      return this.store.recordWebhookDelivery({
        channelId: ch.id,
        channelName: ch.name,
        provider: ch.provider,
        eventType: ev.eventType,
        statusCode: resp.status,
        success: resp.ok,
        latencyMs: Date.now() - t0,
        payloadPreview: payloadStr,
        responsePreview: respText || `HTTP ${resp.status}`,
      });
    } catch (err) {
      return this.store.recordWebhookDelivery({
        channelId: ch.id,
        channelName: ch.name,
        provider: ch.provider,
        eventType: ev.eventType,
        statusCode: 0,
        success: false,
        latencyMs: Date.now() - t0,
        payloadPreview: payloadStr,
        responsePreview: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
