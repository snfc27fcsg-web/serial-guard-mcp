import React, { useState } from "react";
import { toast } from "sonner";
import {
  Activity,
  Bell,
  Copy,
  Download,
  KeyRound,
  Plus,
  Radio,
  Send,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { EnterpriseOverviewPayload, RbacRole, WebhookProvider } from "../types";

interface Props {
  enterprise?: EnterpriseOverviewPayload;
  zh: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefresh: () => Promise<void>;
}

export function EnterpriseGovernancePanel({ enterprise, zh, apiFetch, onRefresh }: Props) {
  // RBAC Key Issuance State
  const [keyName, setKeyName] = useState("Factory-Cursor-Agent-Prod");
  const [keyRole, setKeyRole] = useState<RbacRole>("agent_operator");
  const [keyZones, setKeyZones] = useState("IEC62443-Zone2-FabUtilities");
  const [newlyIssuedRawKey, setNewlyIssuedRawKey] = useState<string | null>(null);

  // Webhook State
  const [whName, setWhName] = useState(() =>
    zh ? "OT 安全值班群 (飞书机器人)" : "OT SecOps Duty Group (Feishu Bot)"
  );
  const [whProvider, setWhProvider] = useState<WebhookProvider>("feishu");
  const [whUrl, setWhUrl] = useState("local://feishu-secops-bot");
  const [whSecret, setWhSecret] = useState("sec_hmac_2026_ot");
  const [testingWh, setTestingWh] = useState(false);

  // Prometheus Live Scrape Preview
  const [metricsPreview, setMetricsPreview] = useState<string>("");
  const [loadingMetrics, setLoadingMetrics] = useState(false);

  const handleIssueKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch("/api/enterprise/rbac/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: keyName.trim(),
        role: keyRole,
        allowedZones: keyZones
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    });
    const data = await res.json();
    if (res.ok && data.rawKey) {
      setNewlyIssuedRawKey(data.rawKey);
      await onRefresh();
      toast.success(
        zh
          ? "已签发 IEC 62443 分级 API 密钥（明文仅展示一次，库内仅存 SHA-256 摘要）"
          : "Issued IEC 62443 RBAC API Key (SHA-256 hashed in SQLite)"
      );
    } else if (!res.ok && res.status !== 403) {
      toast.error(data.message || data.error || (zh ? "签发密钥失败" : "Failed to issue key"));
    }
  };

  const handleRevokeKey = async (id: string) => {
    const res = await apiFetch(`/api/enterprise/rbac/keys/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      await onRefresh();
      toast.info(zh ? "该 API Key 已吊销，后续携带该凭证的 MCP 调用将被 401 拒绝" : "API Key Revoked");
    } else if (res.status !== 403) {
      const data = await res.json().catch(() => ({}));
      toast.error(data.message || data.error || (zh ? "吊销密钥失败" : "Failed to revoke key"));
    }
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch("/api/enterprise/webhooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: whName.trim(),
        provider: whProvider,
        url: whUrl.trim(),
        secret: whSecret.trim(),
        events: ["hitl.created", "twin.blocked", "webhook.test"],
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      await onRefresh();
      toast.success(zh ? "已新增企业 IM 告警审批通道" : "Enterprise Webhook Channel Added");
    } else if (res.status !== 403) {
      toast.error(data.message || data.error || (zh ? "添加通道失败" : "Failed to add webhook"));
    }
  };

  const handleDeleteWebhook = async (id: string) => {
    const res = await apiFetch(`/api/enterprise/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      await onRefresh();
      toast.info(zh ? "已移除 Webhook 通道" : "Webhook Channel Deleted");
    } else if (res.status !== 403) {
      const data = await res.json().catch(() => ({}));
      toast.error(data.message || data.error || (zh ? "移除通道失败" : "Failed to delete webhook"));
    }
  };

  const handleTestWebhooks = async () => {
    setTestingWh(true);
    try {
      const res = await apiFetch("/api/enterprise/webhooks/test", { method: "POST" });
      const data = await res.json();
      await onRefresh();
      toast.success(
        zh
          ? `已向 ${data?.deliveries?.length ?? 0} 个企业飞书/钉钉/Slack 通道投递签名卡片！`
          : `Dispatched signed cards to ${data?.deliveries?.length ?? 0} channels!`
      );
    } finally {
      setTestingWh(false);
    }
  };

  const handleScrapePrometheus = async () => {
    setLoadingMetrics(true);
    try {
      const res = await fetch("/metrics");
      const text = await res.text();
      setMetricsPreview(text);
    } finally {
      setLoadingMetrics(false);
    }
  };

  return (
    <div className="space-y-4 font-mono text-xs">
      {/* Top Row: IEC 62443 RBAC API Keys (6 cols) + Feishu / DingTalk / Slack Out-of-Band Webhooks (6 cols) */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* IEC 62443 RBAC API Key Vault */}
        <section className="rounded-xl border border-slate-800 bg-[#0c111b] p-4 xl:col-span-6">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-2.5">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-amber-400" />
              <span className="font-bold text-slate-100">
                {zh
                  ? "IEC 62443 三权分立 RBAC 密钥中心 (SQLite SHA-256)"
                  : "IEC 62443 3-TIER RBAC API KEY VAULT"}
              </span>
            </div>
            <span className="text-[10px] text-slate-400">Bearer sgk_*</span>
          </div>

          <form onSubmit={handleIssueKey} className="mb-3 grid grid-cols-1 gap-2 md:grid-cols-12">
            <input
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="Client / Agent Name"
              required
              className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100 md:col-span-4"
            />
            <select
              value={keyRole}
              onChange={(e) => setKeyRole(e.target.value as RbacRole)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-amber-300 md:col-span-3"
            >
              <option value="observer">{zh ? "observer (只读巡检)" : "observer (Read-Only)"}</option>
              <option value="agent_operator">{zh ? "agent_operator (受控Agent)" : "agent_operator (Scoped Agent)"}</option>
              <option value="ot_supervisor">{zh ? "ot_supervisor (值班长)" : "ot_supervisor (OT Supervisor)"}</option>
            </select>
            <input
              value={keyZones}
              onChange={(e) => setKeyZones(e.target.value)}
              placeholder="Zone (*)"
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-300 md:col-span-3"
            />
            <button
              type="submit"
              className="flex items-center justify-center gap-1 rounded border border-amber-500/50 bg-amber-600/25 px-2.5 py-1.5 font-bold text-amber-200 hover:bg-amber-600/40 md:col-span-2"
            >
              <Plus className="h-3.5 w-3.5" />
              {zh ? "签发" : "Issue"}
            </button>
          </form>

          {newlyIssuedRawKey && (
            <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/50 bg-emerald-950/40 p-2.5 text-emerald-200">
              <div className="truncate">
                <div className="text-[10px] text-emerald-400">
                  {zh ? "请立即复制保存（SQLite 仅保存 SHA-256 哈希，刷新后不可再见）：" : "Copy one-time raw Bearer key:"}
                </div>
                <code className="font-bold text-white">{newlyIssuedRawKey}</code>
              </div>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(newlyIssuedRawKey);
                  toast.success(zh ? "已复制 API Key" : "Copied");
                }}
                className="shrink-0 rounded border border-emerald-400/50 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-bold hover:bg-emerald-500/30"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="max-h-[240px] overflow-auto rounded-lg border border-slate-800 bg-[#080c14]">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-slate-900 text-[10px] text-slate-400">
                <tr>
                  <th className="px-2 py-1.5">Name</th>
                  <th className="px-2 py-1.5">Role</th>
                  <th className="px-2 py-1.5">Prefix</th>
                  <th className="px-2 py-1.5">Status</th>
                  <th className="px-2 py-1.5 text-right">{zh ? "操作" : "Action"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {(enterprise?.apiKeys ?? []).map((k) => (
                  <tr key={k.id}>
                    <td className="max-w-[110px] truncate px-2 py-1.5 font-semibold text-slate-200" title={k.name}>
                      {k.name}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-cyan-300">{k.role}</span>
                    </td>
                    <td className="max-w-[110px] truncate px-2 py-1.5 text-slate-400" title={`${k.keyPrefix}...`}>
                      {k.keyPrefix}...
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      {k.revoked ? (
                        <span className="text-red-400">REVOKED</span>
                      ) : (
                        <span className="text-emerald-400">ACTIVE</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      {!k.revoked && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeKey(k.id)}
                          className="whitespace-nowrap rounded border border-red-500/40 bg-red-950/30 px-2 py-0.5 text-[10px] text-red-300 hover:bg-red-900/50"
                        >
                          {zh ? "吊销" : "Revoke"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {(enterprise?.apiKeys ?? []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-slate-500">
                      {zh
                        ? "当前处于本地免密开发模式；签发 sgk_* 密钥后可严格验证三权分立权限隔离。"
                        : "No RBAC keys issued yet. Issue one above to test strict role isolation."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Enterprise IM Webhooks (Feishu / DingTalk / WeCom / Slack) */}
        <section className="rounded-xl border border-slate-800 bg-[#0c111b] p-4 xl:col-span-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-cyan-400" />
              <span className="font-bold text-slate-100">
                {zh
                  ? "企业飞书 / 钉钉 / 企微 / Slack 旁路告警与审批通知"
                  : "FEISHU / DINGTALK / WECOM / SLACK WEBHOOKS"}
              </span>
            </div>
            <button
              type="button"
              disabled={testingWh}
              onClick={() => void handleTestWebhooks()}
              className="flex items-center gap-1 rounded border border-cyan-500/50 bg-cyan-950/50 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-900/60"
            >
              <Send className="h-3 w-3" />
              {testingWh ? "..." : zh ? "一键发送演练卡片" : "Send Test Card"}
            </button>
          </div>

          <form onSubmit={handleAddWebhook} className="mb-3 grid grid-cols-1 gap-2 md:grid-cols-12">
            <input
              value={whName}
              onChange={(e) => setWhName(e.target.value)}
              placeholder="Channel Name"
              required
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100 md:col-span-3"
            />
            <select
              value={whProvider}
              onChange={(e) => setWhProvider(e.target.value as WebhookProvider)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-cyan-300 md:col-span-3"
            >
              <option value="feishu">{zh ? "飞书卡片 (Feishu)" : "Feishu Interactive Card"}</option>
              <option value="dingtalk">{zh ? "钉钉加签 (DingTalk)" : "DingTalk Signed Bot"}</option>
              <option value="wecom">{zh ? "企业微信 (WeCom)" : "WeCom (Enterprise WeChat)"}</option>
              <option value="slack">Slack BlockKit</option>
              <option value="generic-hmac">SIEM HMAC-SHA256</option>
            </select>
            <input
              value={whUrl}
              onChange={(e) => setWhUrl(e.target.value)}
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              required
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-200 md:col-span-4"
            />
            <button
              type="submit"
              className="flex items-center justify-center gap-1 rounded border border-emerald-500/50 bg-emerald-600/25 px-2 py-1.5 font-bold text-emerald-200 hover:bg-emerald-600/40 md:col-span-2"
            >
              <Plus className="h-3.5 w-3.5" />
              {zh ? "添加" : "Add"}
            </button>
          </form>

          {/* Configured Channels */}
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {(enterprise?.webhooks.channels ?? []).map((ch) => (
              <span
                key={ch.id}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200"
              >
                <strong className="uppercase text-cyan-300">[{ch.provider}]</strong> {ch.name}
                <button
                  type="button"
                  onClick={() => void handleDeleteWebhook(ch.id)}
                  className="text-slate-400 hover:text-red-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>

          {/* Delivery Logs */}
          <div className="max-h-[190px] space-y-1.5 overflow-y-auto rounded-lg border border-slate-800 bg-[#080c14] p-2">
            {(enterprise?.webhooks.deliveries ?? []).map((d) => (
              <details key={d.id} className="rounded border border-slate-800/80 bg-slate-900/50 p-2">
                <summary className="flex cursor-pointer items-center justify-between text-[11px]">
                  <span>
                    <strong className="uppercase text-cyan-300">[{d.provider}]</strong> {d.channelName} ·{" "}
                    <code className="text-amber-300">{d.eventType}</code>
                  </span>
                  <span className={d.success ? "text-emerald-400" : "text-red-400"}>
                    HTTP {d.statusCode} ({d.latencyMs}ms)
                  </span>
                </summary>
                <pre className="mt-1.5 max-h-32 overflow-x-auto rounded bg-black/50 p-2 text-[10px] text-slate-300">
                  {d.payloadPreview}
                </pre>
              </details>
            ))}
            {(enterprise?.webhooks.deliveries ?? []).length === 0 && (
              <div className="py-4 text-center text-[11px] text-slate-500">
                {zh
                  ? "点击右上角「一键发送演练卡片」或触发 60s 孪生拦截，即可查看飞书/钉钉 HMAC 签名卡片报文。"
                  : "Click Send Test Card to inspect formatted Feishu/DingTalk HMAC payloads."}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: Embedded Aedes MQTT IIoT Stream + CNCF Prometheus OpenMetrics + Compliance CSV Export */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Live Embedded Aedes MQTT Broker Telemetry Feed */}
        <section className="rounded-xl border border-slate-800 bg-[#0c111b] p-4 xl:col-span-6">
          <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2">
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-emerald-400 animate-pulse" />
              <span className="font-bold text-slate-100">
                {zh
                  ? `内置 Aedes MQTT 工业消息总线 (mqtt://127.0.0.1:${enterprise?.mqttBrokerPort ?? 18830})`
                  : `EMBEDDED AEDES IIoT MQTT BROKER`}
              </span>
            </div>
            <span className="rounded bg-emerald-950/60 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
              {enterprise?.mqttMessagesPublished ?? 0} Published
            </span>
          </div>
          <p className="mb-2 text-[11px] text-slate-400">
            {zh
              ? "外部 ThingsBoard / EMQX / Node-RED / SCADA 客户端可直接用标准 MQTT 协议订阅 `v1/devices/+/telemetry`："
              : "Any MQTT v3.1.1/v5 client can subscribe directly to `v1/devices/+/telemetry`:"}
          </p>
          <div className="max-h-[195px] space-y-1.5 overflow-y-auto rounded-lg border border-slate-800 bg-[#080c14] p-2.5 text-[11px]">
            {(enterprise?.recentMqttPayloads ?? []).map((m, i) => (
              <div key={i} className="rounded border border-slate-800/70 bg-slate-900/40 p-1.5">
                <div className="flex justify-between text-[10px] text-emerald-400">
                  <span>TOPIC: {m.topic}</span>
                  <span>{new Date(m.timestamp).toLocaleTimeString()}</span>
                </div>
                <div className="mt-0.5 truncate text-slate-300">{m.payload}</div>
              </div>
            ))}
          </div>
        </section>

        {/* CNCF Prometheus `/metrics` & IEC 62443 Compliance Export */}
        <section className="rounded-xl border border-slate-800 bg-[#0c111b] p-4 xl:col-span-6">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-violet-400" />
              <span className="font-bold text-slate-100">
                {zh ? "Prometheus /metrics 监控暴露与合规审计导出" : "PROMETHEUS /METRICS & IEC 62443 CSV"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleScrapePrometheus()}
                className="rounded border border-violet-500/50 bg-violet-950/40 px-2.5 py-1 text-[11px] text-violet-200 hover:bg-violet-900/50"
              >
                {loadingMetrics ? "..." : zh ? "拉取 /metrics 实时指标" : "Scrape /metrics"}
              </button>
              <a
                href="/api/audit/export.csv"
                download="serialguard-iec62443-audit.csv"
                className="flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-900/50"
              >
                <Download className="h-3.5 w-3.5" />
                {zh ? "导出 IEC 62443 审计 CSV" : "Export Audit CSV"}
              </a>
            </div>
          </div>

          <div className="mb-2 flex items-center gap-2 text-[11px] text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span>
              Grafana / Prometheus Scrape Target:{" "}
              <a href="/metrics" target="_blank" rel="noreferrer" className="text-cyan-300 underline">
                {window.location.origin}/metrics
              </a>
            </span>
          </div>

          <pre className="h-[175px] overflow-auto rounded-lg border border-slate-800 bg-[#080c14] p-2.5 text-[10px] text-slate-300">
            {metricsPreview ||
              (zh
                ? "# 点击上方「拉取 /metrics 实时指标」预览 CNCF OpenMetrics 工业遥测与 AI 防火墙计数器：\n# - serialguard_asset_tag_value{asset,tag,unit,zone}\n# - serialguard_modbus_poll_rtt_ms{asset}\n# - serialguard_twin_preexec_validations_total{asset,outcome,rule}\n# - serialguard_mcp_tool_calls_total{tool,verdict,role}\n# - serialguard_mqtt_published_messages_total\n# - serialguard_webhook_deliveries_total"
                : "# Click 'Scrape /metrics' above to inspect live CNCF OpenMetrics output.")}
          </pre>
        </section>
      </div>
    </div>
  );
}
