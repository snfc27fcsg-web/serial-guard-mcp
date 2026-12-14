// ============================================================================
// CNCF Prometheus OpenMetrics Registry (`/metrics`)
// Ready for direct scraping by enterprise Prometheus, VictoriaMetrics & Grafana
// ============================================================================

import client from "prom-client";

export class EnterpriseMetricsRegistry {
  readonly registry: client.Registry;
  readonly mcpCallsTotal: client.Counter<string>;
  readonly twinValidationsTotal: client.Counter<string>;
  readonly assetTagGauge: client.Gauge<string>;
  readonly modbusPollRttGauge: client.Gauge<string>;
  readonly hitlPendingGauge: client.Gauge<string>;
  readonly mqttPublishedTotal: client.Counter<string>;
  readonly webhookDeliveriesTotal: client.Counter<string>;

  constructor() {
    this.registry = new client.Registry();
    this.registry.setDefaultLabels({ service: "serialguard-ot-firewall" });
    client.collectDefaultMetrics({ register: this.registry, prefix: "serialguard_node_" });

    this.mcpCallsTotal = new client.Counter({
      name: "serialguard_mcp_tool_calls_total",
      help: "Total MCP tool invocations partitioned by tool, verdict, and RBAC role",
      labelNames: ["tool", "verdict", "role"],
      registers: [this.registry],
    });

    this.twinValidationsTotal = new client.Counter({
      name: "serialguard_twin_preexec_validations_total",
      help: "Total 60s pre-execution digital twin physics validations before PLC write",
      labelNames: ["asset", "outcome", "rule"],
      registers: [this.registry],
    });

    this.assetTagGauge = new client.Gauge({
      name: "serialguard_asset_tag_value",
      help: "Live scaled engineering value of polled industrial Modbus/PLC tags",
      labelNames: ["asset", "tag", "unit", "zone"],
      registers: [this.registry],
    });

    this.modbusPollRttGauge = new client.Gauge({
      name: "serialguard_modbus_poll_rtt_ms",
      help: "Modbus TCP/RTU fieldbus round-trip polling latency in milliseconds",
      labelNames: ["asset"],
      registers: [this.registry],
    });

    this.hitlPendingGauge = new client.Gauge({
      name: "serialguard_hitl_pending_requests",
      help: "Current number of suspended AI operations awaiting human supervisor sign-off",
      registers: [this.registry],
    });

    this.mqttPublishedTotal = new client.Counter({
      name: "serialguard_mqtt_published_messages_total",
      help: "Total IIoT telemetry & alarm frames published to MQTT broker",
      labelNames: ["topic_kind"],
      registers: [this.registry],
    });

    this.webhookDeliveriesTotal = new client.Counter({
      name: "serialguard_webhook_deliveries_total",
      help: "Total out-of-band enterprise IM webhook alerts (Feishu/DingTalk/WeCom/Slack)",
      labelNames: ["provider", "status"],
      registers: [this.registry],
    });
  }

  async renderMetrics(): Promise<{ contentType: string; body: string }> {
    return {
      contentType: this.registry.contentType,
      body: await this.registry.metrics(),
    };
  }
}
