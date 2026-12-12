import React, { useEffect, useRef } from "react";
import "@wokwi/elements";
import { Lock, Unlock, OctagonAlert, RotateCcw, Cpu } from "lucide-react";
import type { HardwareTwinSnapshot } from "../types";

// Declare Wokwi custom elements for JSX TypeScript support
declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "wokwi-ssd1306": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
      "wokwi-servo": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        angle?: number;
        horn?: "single" | "double" | "cross";
      };
      "wokwi-led": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        color?: string;
        value?: boolean;
        label?: string;
      };
      "wokwi-slide-switch": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        value?: number;
      };
      "wokwi-pushbutton": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        color?: string;
        label?: string;
      };
    }
  }
}

interface Props {
  port: string;
  twin?: HardwareTwinSnapshot;
  zh: boolean;
  onToggleGpioLock: (locked: boolean) => void;
  onTriggerEstop: (reset: boolean) => void;
}

export function WokwiTwinPanel({ port, twin, zh, onToggleGpioLock, onTriggerEstop }: Props) {
  const oledRef = useRef<(HTMLElement & { imageData?: ImageData; redraw?: () => void }) | null>(null);
  const switchRef = useRef<(HTMLElement & { value?: number }) | null>(null);
  const estopBtnRef = useRef<HTMLElement | null>(null);

  // Render crisp 128x64 dual-color SSD1306 OLED pixels onto Wokwi SSD1306 element
  useEffect(() => {
    const el = oledRef.current;
    if (!el) return;

    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // OLED black background
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, 128, 64);

    const lines = twin?.oledLines ?? [
      port.replace("SIM://", "").slice(0, 16),
      "LINK: ACTIVE",
      "UART: 8N1 LIVE",
      "GUARD: ARMED",
    ];

    // Top 16px yellow header band (authentic dual-color SSD1306 OLED!)
    ctx.font = "bold 10px monospace";
    ctx.textBaseline = "top";
    ctx.fillStyle = twin?.estopLatched ? "#ff4d4d" : "#ffd633";
    ctx.fillText(lines[0] || "SERIALGUARD", 2, 2);
    ctx.fillRect(0, 14, 128, 1);

    // Lower 48px cyan matrix area
    ctx.fillStyle = "#38bdf8";
    ctx.font = "10px monospace";
    if (lines[1]) ctx.fillText(lines[1], 2, 18);
    if (lines[2]) ctx.fillText(lines[2], 2, 31);
    if (lines[3]) ctx.fillText(lines[3], 2, 44);

    // Mini PWM / Duty bar at bottom y=57..62
    const ratio = Math.max(0, Math.min(1, (twin?.fanPwm ?? 0) / 255));
    ctx.strokeStyle = "#1e3a5f";
    ctx.strokeRect(2, 57, 124, 5);
    ctx.fillStyle = "#22d3ee";
    ctx.fillRect(3, 58, Math.round(122 * ratio), 3);

    const imgData = ctx.getImageData(0, 0, 128, 64);
    el.imageData = imgData;
    el.redraw?.();
  }, [twin, port]);

  // Wire Wokwi slide-switch & pushbutton DOM custom events
  useEffect(() => {
    const sw = switchRef.current;
    if (!sw) return;
    const handler = () => {
      const nextLocked = Boolean(sw.value);
      onToggleGpioLock(nextLocked);
    };
    sw.addEventListener("input", handler);
    return () => sw.removeEventListener("input", handler);
  }, [onToggleGpioLock]);

  useEffect(() => {
    const btn = estopBtnRef.current;
    if (!btn) return;
    const handler = () => onTriggerEstop(false);
    btn.addEventListener("button-press", handler);
    return () => btn.removeEventListener("button-press", handler);
  }, [onTriggerEstop]);

  const isOverheat = (twin?.temperatureC ?? 0) > 45;
  const isLocked = Boolean(twin?.gpioWriteProtect);
  const isEstop = Boolean(twin?.estopLatched);

  return (
    <div className="pcb-stage relative flex flex-col justify-between rounded-xl border border-emerald-900/50 p-4 shadow-inner">
      {/* PCB Header Bar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-emerald-900/40 pb-2.5">
        <div className="flex items-center gap-2">
          <Cpu className="h-4 w-4 text-emerald-400" />
          <span className="font-mono text-xs font-bold tracking-wider text-emerald-300">
            {zh ? "WOKWI 硬件数字孪生靶机" : "WOKWI HARDWARE DIGITAL TWIN"}
          </span>
          <span className="rounded bg-emerald-950/90 px-2 py-0.5 font-mono text-[11px] text-emerald-300 border border-emerald-800/60">
            {port}
          </span>
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px]">
          <span className="text-zinc-400">FW:</span>
          <span className="text-cyan-300">{twin?.firmwareVersion ?? "hardware-passthrough"}</span>
        </div>
      </div>

      {/* Main Electronic Components Layout */}
      <div className="grid grid-cols-1 items-center gap-4 md:grid-cols-12">
        {/* Left: SSD1306 128x64 OLED Display */}
        <div className="flex flex-col items-center justify-center rounded-lg border border-zinc-800/80 bg-black/45 p-2.5 md:col-span-5">
          <wokwi-ssd1306 ref={oledRef as React.RefObject<HTMLElement>} />
          <span className="mt-1 font-mono text-[10px] text-zinc-400">
            SSD1306 128×64 I2C OLED
          </span>
        </div>

        {/* Center: Mechanical Servo Valve/Actuator + Status LEDs */}
        <div className="flex flex-col items-center justify-between gap-3 rounded-lg border border-zinc-800/80 bg-black/35 p-3 md:col-span-4">
          <div className="flex items-center gap-4">
            <wokwi-led color="green" value={Boolean(twin?.relayOn)} label="PWR" />
            <wokwi-led color="cyan" value={(twin?.rxCount ?? 0) > 0} label="UART" />
            <wokwi-led color="orange" value={isLocked} label="WP" />
            <wokwi-led color="red" value={isEstop || isOverheat} label="ALM" />
          </div>

          <div className="flex flex-col items-center">
            <div className="scale-75 transform origin-center -my-3">
              <wokwi-servo angle={twin?.servoAngle ?? 45} horn="double" />
            </div>
            <span className="font-mono text-[11px] text-amber-300">
              {zh ? `冷却/泄压伺服阀: ${twin?.servoAngle ?? 0}°` : `Relief Valve Servo: ${twin?.servoAngle ?? 0}°`}
            </span>
          </div>
        </div>

        {/* Right: Physical Hardware Interlocks (GPIO Slide Switch & Red E-Stop Button!) */}
        <div className="flex flex-col justify-between gap-3 rounded-lg border border-amber-900/40 bg-black/45 p-3 md:col-span-3">
          <div className="flex flex-col items-center border-b border-zinc-800 pb-2.5">
            <div className="mb-1 flex items-center gap-1 font-mono text-[11px] font-semibold text-amber-300">
              {isLocked ? <Lock className="h-3.5 w-3.5 text-amber-400" /> : <Unlock className="h-3.5 w-3.5 text-emerald-400" />}
              <span>{zh ? "物理写保护锁 (WP)" : "GPIO WP Lock"}</span>
            </div>
            <wokwi-slide-switch
              ref={switchRef as React.RefObject<HTMLElement>}
              value={isLocked ? 1 : 0}
            />
            <button
              type="button"
              onClick={() => onToggleGpioLock(!isLocked)}
              className={`mt-1.5 w-full rounded px-2 py-1 font-mono text-[11px] font-semibold transition ${
                isLocked
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/50"
                  : "bg-zinc-800/80 text-zinc-300 border border-zinc-700 hover:bg-zinc-700"
              }`}
            >
              {isLocked ? (zh ? "已锁定 (拒绝AI写入)" : "LOCKED (RO)") : (zh ? "未锁定 (点击上锁)" : "UNLOCKED (RW)")}
            </button>
          </div>

          <div className="flex flex-col items-center">
            <span className="mb-1 font-mono text-[11px] font-semibold text-red-400">
              {zh ? "硬件急停按钮" : "Physical E-Stop"}
            </span>
            <div className="scale-90">
              <wokwi-pushbutton ref={estopBtnRef} color="red" label="E-STOP" />
            </div>
            {isEstop ? (
              <button
                type="button"
                onClick={() => onTriggerEstop(true)}
                className="mt-1 flex w-full items-center justify-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/20 px-2 py-1 font-mono text-[11px] text-emerald-300 hover:bg-emerald-500/30"
              >
                <RotateCcw className="h-3 w-3" />
                {zh ? "复位急停" : "Reset E-Stop"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onTriggerEstop(false)}
                className="mt-1 flex w-full items-center justify-center gap-1 rounded border border-red-500/40 bg-red-950/50 px-2 py-1 font-mono text-[11px] text-red-300 hover:bg-red-900/60"
              >
                <OctagonAlert className="h-3 w-3" />
                {zh ? "拍下急停" : "Latch E-Stop"}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Live Telemetry Readout Strip */}
      <div className="mt-3 grid grid-cols-2 gap-2 border-t border-emerald-900/40 pt-2.5 font-mono text-xs sm:grid-cols-5">
        <div className="rounded bg-black/40 px-2.5 py-1.5 border border-zinc-800/80">
          <div className="text-[10px] text-zinc-400">{zh ? "核心温度" : "TEMP"}</div>
          <div className={`text-sm font-bold ${isOverheat ? "text-red-400" : "text-cyan-300"}`}>
            {twin ? `${twin.temperatureC.toFixed(2)} °C` : "--"}
          </div>
        </div>
        <div className="rounded bg-black/40 px-2.5 py-1.5 border border-zinc-800/80">
          <div className="text-[10px] text-zinc-400">{zh ? "母线电压 / 电流" : "BUS V / I"}</div>
          <div className="text-sm font-bold text-emerald-300">
            {twin ? `${twin.voltageV.toFixed(1)}V · ${twin.currentA.toFixed(2)}A` : "--"}
          </div>
        </div>
        <div className="rounded bg-black/40 px-2.5 py-1.5 border border-zinc-800/80">
          <div className="text-[10px] text-zinc-400">{zh ? "腔体压力" : "PRESSURE"}</div>
          <div className="text-sm font-bold text-violet-300">
            {twin ? `${twin.pressurePsi.toFixed(1)} PSI` : "--"}
          </div>
        </div>
        <div className="rounded bg-black/40 px-2.5 py-1.5 border border-zinc-800/80">
          <div className="text-[10px] text-zinc-400">{zh ? "风扇占空比" : "FAN PWM"}</div>
          <div className="text-sm font-bold text-amber-300">
            {twin ? `${twin.fanPwm} / 255` : "--"}
          </div>
        </div>
        <div className="rounded bg-black/40 px-2.5 py-1.5 border border-zinc-800/80">
          <div className="text-[10px] text-zinc-400">{zh ? "主继电器" : "MAIN RELAY"}</div>
          <div className={`text-sm font-bold ${twin?.relayOn ? "text-emerald-400" : "text-red-400"}`}>
            {twin ? (twin.relayOn ? "CLOSED (ON)" : "OPEN (CUT)") : "--"}
          </div>
        </div>
      </div>
    </div>
  );
}
