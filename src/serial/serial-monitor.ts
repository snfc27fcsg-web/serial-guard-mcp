// ============================================================================
// Persistent Multi-Port Serial Monitor + Telemetry Parser + XMODEM Bridge
// Adapted from @yuanchilin/mcp-serial (MIT License) with Virtual Twin Bus support
// ============================================================================

import type { SerialStatus, SerialSendOptions, ResponseMode } from "./types.js";
import { RingBuffer } from "./ring-buffer.js";
import { SerialPort } from "serialport";
import type { ServerResponse } from "node:http";
import type { WebSocket } from "ws";
import { XmodemSender, type XmodemIO, type XmodemOptions, type XmodemResult } from "./xmodem.js";
import { virtualHardwareBus, type VirtualHardwareBus, type PortTransportLike } from "../simulator/virtual-boards.js";

export interface TelemetrySample {
  timestamp: number;
  temperatureC: number;
  voltageV: number;
  currentA: number;
  fanPwm: number;
  servoAngle: number;
  pressurePsi: number;
  relayOn: boolean;
}

interface ClientInfo {
  res: ServerResponse | null;
  connectedAt: number;
  lastSeen: number;
  name: string;
  ip: string;
}

interface WSClient {
  ws: WebSocket;
  name: string;
  clientId?: string;
  ip?: string;
}

function controlGraceMs(): number {
  const raw = Number(process.env.SERIAL_CONTROL_GRACE_MS);
  if (Number.isFinite(raw) && raw >= 0) return raw;
  return 10_000;
}

export class SerialMonitor {
  serialPort: PortTransportLike | null = null;
  port = "";
  baudRate = 0;
  startedAt: Date | null = null;
  buffer: RingBuffer;
  sseClients = new Map<string, ClientInfo>();
  wsClients = new Set<WSClient>();
  controllerClientId: string | null = null;

  /** Live parsed telemetry waveform ring (up to 360 points = 3 minutes @ 2Hz) */
  telemetryHistory: TelemetrySample[] = [];
  rxBytesTotal = 0;
  txBytesTotal = 0;
  lastRxAt = 0;
  lastTxAt = 0;

  onFrameHook?: (port: string, direction: "rx" | "tx", bytes: number, sample?: TelemetrySample) => void;

  private lineParseRemainder = "";
  private pendingReleaseController: string | null = null;
  private controlReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private sendQueue: Promise<void> = Promise.resolve();
  private pendingBytes: Buffer = Buffer.alloc(0);
  private xferSink: ((b: Buffer) => void) | null = null;
  private xferAbort: AbortController | null = null;
  private hwBus: VirtualHardwareBus;

  constructor(bufferMaxSize: number, hwBus: VirtualHardwareBus = virtualHardwareBus) {
    this.buffer = new RingBuffer(bufferMaxSize);
    this.hwBus = hwBus;
  }

  isActive(): boolean {
    return this.serialPort !== null && this.serialPort.isOpen;
  }

  isVirtual(): boolean {
    return this.hwBus.isVirtualPort(this.port);
  }

  getStatus(): SerialStatus & { simulated: boolean; rxBytesTotal: number; txBytesTotal: number; lastRxAt: number; lastTxAt: number } {
    const clients = Array.from(this.sseClients.entries()).map(([id, info]) => ({
      clientId: id,
      name: info.name,
      ip: info.ip,
      isController: id === this.controllerClientId,
    }));
    return {
      connected: this.isActive(),
      port: this.port,
      baudRate: this.baudRate,
      simulated: this.isVirtual(),
      startedAt: this.startedAt?.toISOString() ?? null,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt.getTime() : 0,
      stats: this.buffer.getStats(),
      rxBytesTotal: this.rxBytesTotal,
      txBytesTotal: this.txBytesTotal,
      lastRxAt: this.lastRxAt,
      lastTxAt: this.lastTxAt,
      clientCount: this.sseClients.size,
      controllerClientId: this.controllerClientId,
      clients,
    };
  }

  isController(clientId: string): boolean {
    return this.controllerClientId === clientId;
  }

  /** Single byte-level RX entry point shared by physical SerialPort and Virtual Hardware Twins */
  ingest(data: Buffer): void {
    this.rxBytesTotal += data.length;
    this.lastRxAt = Date.now();

    if (this.xferSink) {
      try {
        this.xferSink(data);
      } catch {
        /* protocol handler isolated from normal buffer */
      }
    }
    const merged = this.pendingBytes.length > 0 ? Buffer.concat([this.pendingBytes, data]) : data;
    const { complete, incomplete } = splitCompleteUTF8(merged);
    this.pendingBytes = incomplete;
    if (complete.length > 0) {
      const text = complete.toString("utf-8");
      this.buffer.append(text);
      this.broadcastSSE(text);
      this.broadcastWS(complete);
      const latestSample = this.parseTelemetrySentences(text);
      this.onFrameHook?.(this.port, "rx", data.length, latestSample);
    } else {
      this.onFrameHook?.(this.port, "rx", data.length);
    }
  }

  /** Parse $SGTLM NMEA or key=value telemetry sentences emitted by simulated or real MCUs for uPlot oscilloscope */
  private parseTelemetrySentences(chunk: string): TelemetrySample | undefined {
    this.lineParseRemainder += chunk;
    if (this.lineParseRemainder.length > 8192) {
      this.lineParseRemainder = this.lineParseRemainder.slice(-4096);
    }
    let idx: number;
    let latest: TelemetrySample | undefined;
    while ((idx = this.lineParseRemainder.indexOf("\n")) >= 0) {
      const line = this.lineParseRemainder.slice(0, idx).trim();
      this.lineParseRemainder = this.lineParseRemainder.slice(idx + 1);
      if (!line.startsWith("$SGTLM,")) continue;
      const star = line.indexOf("*");
      const body = star > 0 ? line.slice(1, star) : line.slice(1);
      const kv: Record<string, string> = {};
      for (const part of body.split(",")) {
        const eq = part.indexOf("=");
        if (eq > 0) kv[part.slice(0, eq)] = part.slice(eq + 1);
      }
      if (kv.T !== undefined) {
        latest = {
          timestamp: Date.now(),
          temperatureC: Number(kv.T) || 0,
          voltageV: Number(kv.V) || 0,
          currentA: Number(kv.I) || 0,
          fanPwm: Number(kv.PWM) || 0,
          servoAngle: Number(kv.SERVO) || 0,
          pressurePsi: Number(kv.PSI) || 14.7,
          relayOn: kv.RELAY !== "0",
        };
        this.telemetryHistory.push(latest);
        if (this.telemetryHistory.length > 360) {
          this.telemetryHistory.shift();
        }
      }
    }
    return latest;
  }

  async start(port: string, baudRate: number): Promise<void> {
    if (this.isActive()) {
      await this.stop();
    }

    // Virtual Hardware Twin path (zero driver / cloud ready)
    if (this.hwBus.isVirtualPort(port)) {
      const vp = this.hwBus.openVirtualPort(port, (data) => this.ingest(data));
      this.serialPort = vp;
      this.port = port;
      this.baudRate = baudRate;
      this.startedAt = new Date();
      this.broadcastStatus();
      return;
    }

    // Physical Hardware SerialPort path (COM* / /dev/ttyUSB* / /dev/ttyACM*)
    return new Promise((resolve, reject) => {
      const sp = new SerialPort({
        path: port,
        baudRate,
        autoOpen: false,
      });

      sp.on("data", (data: Buffer) => this.ingest(data));
      sp.on("error", (err: Error) => {
        this.broadcastSSE(`\n[ERROR] ${err.message}\n`);
      });
      sp.on("close", () => {
        this.broadcastSSE("\n[PORT CLOSED]\n");
        this.serialPort = null;
        this.startedAt = null;
        this.broadcastStatus();
      });

      sp.open((err) => {
        if (err) {
          reject(new Error(`Failed to open serial port ${port}: ${err.message}`));
          return;
        }
        this.serialPort = sp as unknown as PortTransportLike;
        this.port = port;
        this.baudRate = baudRate;
        this.startedAt = new Date();
        this.broadcastStatus();
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    const sp = this.serialPort;
    if (!sp) return;
    this.serialPort = null;
    this.startedAt = null;

    return new Promise((resolve) => {
      if (!sp.isOpen) {
        this.broadcastStatus();
        resolve();
        return;
      }
      sp.close(() => {
        this.broadcastStatus();
        resolve();
      });
    });
  }

  private recordTx(len: number): void {
    this.txBytesTotal += len;
    this.lastTxAt = Date.now();
    this.onFrameHook?.(this.port, "tx", len);
  }

  async send(command: string, lineEnding: string, timeout: number, options: SerialSendOptions = {}): Promise<string> {
    const run = this.sendQueue.then(() => this.sendNow(command, lineEnding, timeout, options));
    this.sendQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async sendNow(command: string, lineEnding: string, timeout: number, options: SerialSendOptions = {}): Promise<string> {
    if (!this.serialPort || !this.serialPort.isOpen) {
      throw new Error("Serial port is not open; call serial_start first.");
    }

    const mode: ResponseMode = options.responseMode || "line";
    const stableThreshold = Math.max(120, Number.parseInt(process.env.SERIAL_RESPONSE_STABLE_MS || "450", 10));

    return new Promise((resolve, reject) => {
      const preSendOffset = this.buffer.totalBytes;
      const sp = this.serialPort!;
      let polling = true;
      let settled = false;
      let timeoutId: NodeJS.Timeout | null = null;
      let pollTimer: NodeJS.Timeout | null = null;

      const cleanup = () => {
        if (timeoutId) clearTimeout(timeoutId);
        if (pollTimer) clearTimeout(pollTimer);
      };

      const filterResponseText = (rawText: string): string => {
        // Strip periodic $SGTLM background telemetry lines when waiting for command replies if non-telemetry reply exists
        const lines = rawText.split(/\r?\n/);
        const nonTelem = lines.filter((l) => l.trim() && !l.trim().startsWith("$SGTLM,"));
        if (nonTelem.length > 0 && mode === "line" && !command.toUpperCase().includes("SGTLM")) {
          return nonTelem.join("\r\n");
        }
        return rawText;
      };

      const buildResponse = (text: string): string => {
        const cleaned = filterResponseText(text);
        if (mode === "line") {
          const idx = cleaned.search(/\r\n|\n|\r/);
          if (idx >= 0) return cleaned.slice(0, idx + (cleaned[idx] === "\r" && cleaned[idx + 1] === "\n" ? 2 : 1)).trim();
          return cleaned.trim();
        }
        if (mode === "marker") {
          const marker = options.endMarker || "";
          if (!marker) return text;
          const idx = text.indexOf(marker);
          if (idx >= 0) return text.slice(0, idx + marker.length);
          return text;
        }
        if (mode === "regex") {
          const pattern = options.endMarker || "";
          if (!pattern) return text;
          try {
            const match = new RegExp(pattern).exec(text);
            if (match && match.index >= 0) return text.slice(0, match.index + match[0].length);
          } catch { /* fallback */ }
          return text;
        }
        if (mode === "length") {
          const expected = Number(options.expectedLength || 0);
          if (!expected || expected <= 0) return text;
          return Buffer.from(text, "utf-8").subarray(0, expected).toString("utf-8");
        }
        return filterResponseText(text).trim() || text.trim();
      };

      const shouldComplete = (text: string): boolean => {
        if (text.length === 0) return false;
        if (mode === "line") {
          const nonTelem = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("$SGTLM,"));
          return nonTelem.length > 0 && /\r\n|\n|\r/.test(text);
        }
        if (mode === "marker") {
          const marker = options.endMarker || "";
          return !!marker && text.includes(marker);
        }
        if (mode === "regex") {
          const pattern = options.endMarker || "";
          if (!pattern) return false;
          try { return new RegExp(pattern).test(text); } catch { return false; }
        }
        if (mode === "length") {
          const expected = Number(options.expectedLength || 0);
          return expected > 0 && Buffer.byteLength(text, "utf-8") >= expected;
        }
        return false;
      };

      const finish = (cb: () => string, shouldReject = false) => {
        if (settled) return;
        settled = true;
        polling = false;
        cleanup();
        if (shouldReject) {
          try { cb(); } catch (e) { reject(e); }
          return;
        }
        resolve(cb());
      };

      timeoutId = setTimeout(() => {
        if (settled) return;
        const { text } = this.buffer.getSince(preSendOffset);
        finish(() => buildResponse(text) || "(timeout - no response)");
      }, timeout);

      const payload = command + lineEnding;
      this.recordTx(Buffer.byteLength(payload, "utf-8"));
      sp.write(payload, (err) => {
        if (err) {
          finish(() => { throw err; }, true);
          return;
        }
        let elapsed = 0;
        const pollInterval = 30;
        let lastTotalBytes = preSendOffset;

        const poll = () => {
          if (!polling || settled) return;
          const { text } = this.buffer.getSince(preSendOffset);
          const currentTotal = this.buffer.totalBytes;
          elapsed += pollInterval;
          if (currentTotal > lastTotalBytes) {
            lastTotalBytes = currentTotal;
            elapsed = 0;
          }
          if (mode !== "timeout" && shouldComplete(text)) {
            finish(() => buildResponse(text) || "(empty response)");
            return;
          }
          if (mode === "timeout" && elapsed >= stableThreshold) {
            finish(() => buildResponse(text) || "(no response)");
            return;
          }
          pollTimer = setTimeout(poll, pollInterval);
        };
        pollTimer = setTimeout(poll, pollInterval);
      });
    });
  }

  async sendRaw(command: string, lineEnding: string): Promise<void> {
    if (!this.serialPort || !this.serialPort.isOpen) throw new Error("Serial port not open");
    const payload = lineEnding !== "" ? command + lineEnding : command;
    this.recordTx(Buffer.byteLength(payload, "utf-8"));
    return new Promise((resolve, reject) => {
      this.serialPort!.write(payload, (err) => (err ? reject(err) : resolve()));
    });
  }

  async write(data: string): Promise<void> {
    if (!this.serialPort || !this.serialPort.isOpen) throw new Error("Serial port not open");
    this.recordTx(Buffer.byteLength(data, "utf-8"));
    return new Promise((resolve, reject) => {
      this.serialPort!.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  async writeBuffer(data: Buffer): Promise<void> {
    if (!this.serialPort || !this.serialPort.isOpen) throw new Error("Serial port not open");
    this.recordTx(data.length);
    return new Promise((resolve, reject) => {
      this.serialPort!.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  addWSClient(ws: WebSocket, name: string, clientId?: string, ip?: string, opts: { replay?: boolean } = {}): void {
    this.wsClients.add({ ws, name, clientId, ip });
    if (opts.replay) this.replayBufferTo(ws);
    ws.on("message", (data: Buffer) => {
      if (this.serialPort && this.serialPort.isOpen) {
        this.recordTx(data.length);
        this.serialPort.write(data);
      }
    });
    ws.on("close", () => {
      for (const c of this.wsClients) if (c.ws === ws) { this.wsClients.delete(c); break; }
    });
    ws.on("error", () => {
      for (const c of this.wsClients) if (c.ws === ws) { this.wsClients.delete(c); break; }
    });
  }

  replayBufferTo(ws: WebSocket): void {
    const history = this.buffer.getAll();
    if (!history) return;
    try { ws.send(Buffer.from(history, "utf-8")); } catch { /* ignore */ }
  }

  broadcastWS(data: Buffer): void {
    for (const c of this.wsClients) {
      try { c.ws.send(data); } catch { this.wsClients.delete(c); }
    }
  }

  addClient(clientId: string, res: ServerResponse, name: string, ip: string): void {
    const existing = this.sseClients.get(clientId);
    if (existing && existing.res && existing.res !== res) {
      try { existing.res.end(); } catch { /* ignore */ }
    }
    this.sseClients.set(clientId, { res, connectedAt: Date.now(), lastSeen: Date.now(), name, ip });
    if (this.pendingReleaseController === clientId) {
      this.pendingReleaseController = null;
      if (this.controlReleaseTimer) { clearTimeout(this.controlReleaseTimer); this.controlReleaseTimer = null; }
    }
    if (!this.controllerClientId) this.controllerClientId = clientId;
  }

  removeClient(clientId: string, res?: ServerResponse): void {
    const existing = this.sseClients.get(clientId);
    if (existing && res && existing.res !== res) return;
    this.sseClients.delete(clientId);
    if (this.controllerClientId === clientId) {
      const graceMs = controlGraceMs();
      if (graceMs > 0) {
        if (this.controlReleaseTimer) clearTimeout(this.controlReleaseTimer);
        this.pendingReleaseController = clientId;
        this.controlReleaseTimer = setTimeout(() => {
          this.controlReleaseTimer = null;
          this.pendingReleaseController = null;
          if (this.controllerClientId === clientId) {
            this.controllerClientId = this.getOldestClient();
            this.broadcastStatus();
          }
        }, graceMs);
        if (typeof this.controlReleaseTimer.unref === "function") this.controlReleaseTimer.unref();
      } else {
        this.controllerClientId = this.getOldestClient();
        this.broadcastStatus();
      }
    }
  }

  getOldestClient(): string | null {
    let oldest: string | null = null;
    let oldestTime = Infinity;
    for (const [id, info] of this.sseClients) {
      if (info.connectedAt < oldestTime) { oldestTime = info.connectedAt; oldest = id; }
    }
    return oldest;
  }

  broadcastStatus(): void {
    if (this.sseClients.size === 0) return;
    const frame = `event: status\ndata: ${JSON.stringify(this.getStatus())}\n\n`;
    for (const [, c] of this.sseClients) {
      if (c.res) { try { c.res.write(frame); } catch { /* ignore */ } }
    }
  }

  broadcastEvent(event: string, payload: unknown): void {
    if (this.sseClients.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const [, c] of this.sseClients) {
      if (c.res) { try { c.res.write(frame); } catch { /* ignore */ } }
    }
  }

  isXferActive(): boolean {
    return this.xferAbort !== null;
  }

  cancelXfer(): boolean {
    if (!this.xferAbort) return false;
    this.xferAbort.abort();
    return true;
  }

  private makeXmodemIO(ac: AbortController): { io: XmodemIO; dispose: () => void } {
    const queue: Buffer[] = [];
    let waiter: ((b: Buffer) => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const wake = (b: Buffer): void => {
      if (!waiter) return;
      const w = waiter;
      waiter = null;
      if (timer) { clearTimeout(timer); timer = null; }
      w(b);
    };
    const sink = (b: Buffer): void => {
      if (waiter) wake(b);
      else queue.push(b);
    };
    const onAbort = (): void => wake(Buffer.alloc(0));
    ac.signal.addEventListener("abort", onAbort);
    this.xferSink = sink;
    return {
      io: {
        write: (buf: Buffer) => this.writeBuffer(buf),
        read: (timeoutMs: number) =>
          new Promise<Buffer>((resolve) => {
            const q = queue.shift();
            if (q) return resolve(q);
            waiter = resolve;
            timer = setTimeout(() => {
              waiter = null;
              timer = null;
              resolve(Buffer.alloc(0));
            }, timeoutMs);
          }),
      },
      dispose: () => {
        ac.signal.removeEventListener("abort", onAbort);
        this.xferSink = null;
        if (timer) { clearTimeout(timer); timer = null; }
        waiter = null;
        queue.length = 0;
      },
    };
  }

  async xmodemSend(data: Buffer, opts: XmodemOptions & { label?: string } = {}): Promise<XmodemResult> {
    if (!this.isActive()) throw new Error("Serial port not open");
    if (this.xferAbort) throw new Error(`Port ${this.port} already has an XMODEM transfer in progress`);

    // If attached to virtual STM32 bootloader, automatically wake its XMODEM 'C' handshake state machine!
    const vBoard = this.hwBus.getBoard(this.port);
    vBoard?.prepareBootloaderXmodem();

    const ac = new AbortController();
    this.xferAbort = ac;
    const { io, dispose } = this.makeXmodemIO(ac);
    this.broadcastEvent("xfer", {
      state: "start",
      port: this.port,
      label: opts.label || "firmware.bin",
      totalBytes: data.length,
      mode: opts.mode || "crc",
      timestamp: Date.now(),
    });
    try {
      const sender = new XmodemSender(io, {
        ...opts,
        signal: ac.signal,
        onProgress: (p) => {
          this.broadcastEvent("xfer", { state: "progress", port: this.port, timestamp: Date.now(), ...p });
          opts.onProgress?.(p);
        },
      });
      const res = await sender.send(data);
      this.broadcastEvent("xfer", { state: res.ok ? "done" : "error", port: this.port, timestamp: Date.now(), ...res });
      return res;
    } finally {
      dispose();
      this.xferAbort = null;
    }
  }

  broadcastSSE(data: string): void {
    if (this.sseClients.size === 0) return;
    const eventData = `data: ${JSON.stringify({ timestamp: Date.now(), text: data })}\n\n`;
    for (const [, c] of this.sseClients) {
      if (c.res) { try { c.res.write(eventData); } catch { /* ignore */ } }
    }
  }

  dispose(): void {
    if (this.controlReleaseTimer) { clearTimeout(this.controlReleaseTimer); this.controlReleaseTimer = null; }
    for (const [, c] of this.sseClients) { try { c.res?.end(); } catch { /* ignore */ } }
    this.sseClients.clear();
    for (const c of this.wsClients) { try { c.ws.close(); } catch { /* ignore */ } }
    this.wsClients.clear();
    if (this.isActive()) {
      try { this.serialPort?.close(); } catch { /* ignore */ }
      this.serialPort = null;
      this.startedAt = null;
    }
  }
}

function splitCompleteUTF8(buffer: Buffer): { complete: Buffer; incomplete: Buffer } {
  const len = buffer.length;
  for (let i = len - 1; i >= 0 && i >= len - 4; i--) {
    const byte = buffer[i];
    if ((byte & 0x80) === 0x00) return { complete: buffer, incomplete: Buffer.alloc(0) };
    if ((byte & 0xc0) === 0xc0) {
      const seqLen = (byte & 0xe0) === 0xc0 ? 2 : (byte & 0xf0) === 0xe0 ? 3 : (byte & 0xf8) === 0xf0 ? 4 : 1;
      if (len - i < seqLen) return { complete: buffer.subarray(0, i), incomplete: buffer.subarray(i) };
      return { complete: buffer, incomplete: Buffer.alloc(0) };
    }
  }
  return { complete: Buffer.alloc(0), incomplete: buffer };
}
