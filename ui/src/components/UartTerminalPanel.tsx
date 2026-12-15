import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { TerminalSquare, Trash2, Send } from "lucide-react";

interface Props {
  port: string;
  sandboxId?: string;
  authToken?: string;
  zh: boolean;
}

export function UartTerminalPanel({ port, sandboxId = "default", authToken = "", zh }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [cmdInput, setCmdInput] = useState("");
  const [wsConnected, setWsConnected] = useState(false);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      convertEol: true,
      scrollback: 2000,
      theme: {
        background: "#090c10",
        foreground: "#d1fae5",
        cursor: "#f59e0b",
        selectionBackground: "rgba(56, 189, 248, 0.28)",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    setTimeout(() => {
      try { fit.fit(); } catch { /* ignore */ }
    }, 30);
    termRef.current = term;

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const tokenQs = authToken.trim() ? `&token=${encodeURIComponent(authToken.trim())}` : "";
    const wsUrl = `${proto}//${window.location.host}/ws?port=${encodeURIComponent(port)}&sandbox=${encodeURIComponent(sandboxId)}&replay=1${tokenQs}`;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      term.writeln(`\x1b[38;5;75m[SerialGuard WS] Attached to ${port} (Direct UART stream)\x1b[0m`);
    };
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
      } else {
        term.write(String(ev.data));
      }
    };
    ws.onclose = () => {
      setWsConnected(false);
    };

    // Direct keyboard passthrough to UART
    const disp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    });

    const ro = new ResizeObserver(() => {
      try { fit.fit(); } catch { /* ignore */ }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      disp.dispose();
      try { ws.close(); } catch { /* ignore */ }
      term.dispose();
      termRef.current = null;
      wsRef.current = null;
    };
  }, [port, sandboxId, authToken]);

  const sendLine = (line: string) => {
    if (!line.trim()) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      termRef.current?.writeln(`\x1b[38;5;214m> ${line}\x1b[0m`);
      wsRef.current.send(line + "\r\n");
    }
  };

  const quickCommands = ["STATUS", "HELP", "SET PWM 135", "SET SERVO 90", "OLED GUARD_OK"];

  return (
    <div className="flex flex-col rounded-xl border border-zinc-800 bg-[#11151d] p-3.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TerminalSquare className="h-4 w-4 text-emerald-400" />
          <span className="font-mono text-xs font-bold tracking-wide text-zinc-200">
            {zh ? "XTERM.JS 双向串口终端 (RX/TX 原始字节流)" : "XTERM.JS BIDIRECTIONAL UART TERMINAL"}
          </span>
          <span
            className={`inline-block h-2 w-2 rounded-full ${wsConnected ? "bg-emerald-400" : "bg-red-500"}`}
            title={wsConnected ? "WebSocket Connected" : "Disconnected"}
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {quickCommands.map((qc) => (
            <button
              key={qc}
              type="button"
              onClick={() => sendLine(qc)}
              className="rounded border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300 hover:border-emerald-500/50 hover:text-emerald-300"
            >
              {qc}
            </button>
          ))}
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 font-mono text-[11px] text-zinc-300 hover:bg-zinc-700"
          >
            <Trash2 className="h-3 w-3" />
            {zh ? "清屏" : "Clear"}
          </button>
        </div>
      </div>

      <div ref={hostRef} className="h-[195px] w-full overflow-hidden rounded-lg border border-zinc-800/90 bg-[#090c10] p-1.5" />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendLine(cmdInput);
          setCmdInput("");
        }}
        className="mt-2 flex gap-2"
      >
        <input
          type="text"
          value={cmdInput}
          onChange={(e) => setCmdInput(e.target.value)}
          placeholder={
            zh
              ? "直接向串口发送指令，例如 STATUS / SET PWM 160 / WRITE REG 40002 120 ..."
              : "Send raw UART command (e.g. STATUS, SET PWM 160, HELP)..."
          }
          className="flex-1 rounded-lg border border-zinc-800 bg-[#090c10] px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-500 focus:border-cyan-500 focus:outline-none"
        />
        <button
          type="submit"
          className="flex items-center gap-1.5 rounded-lg border border-emerald-600/50 bg-emerald-600/20 px-3 py-1.5 font-mono text-xs font-semibold text-emerald-300 hover:bg-emerald-600/30"
        >
          <Send className="h-3.5 w-3.5" />
          {zh ? "发送 CR/LF" : "Send"}
        </button>
      </form>
    </div>
  );
}
