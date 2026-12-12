import React, { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import { Activity, Pause, Play } from "lucide-react";
import type { TelemetrySample } from "../types";

interface Props {
  samples: TelemetrySample[];
  zh: boolean;
}

export function OscilloscopePanel({ samples, zh }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<uPlot | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const opts: uPlot.Options = {
      width: Math.max(320, el.clientWidth - 8),
      height: 195,
      cursor: { show: true },
      scales: {
        x: { time: true },
        temp: { auto: false, range: [15, 85] },
        pwm: { auto: false, range: [0, 265] },
      },
      axes: [
        {
          stroke: "#6b7280",
          grid: { stroke: "rgba(255,255,255,0.05)", width: 1 },
          ticks: { stroke: "rgba(255,255,255,0.08)" },
        },
        {
          scale: "temp",
          stroke: "#38bdf8",
          grid: { stroke: "rgba(255,255,255,0.05)", width: 1 },
          values: (_u, vals) => vals.map((v) => `${v}°`),
          size: 42,
        },
        {
          scale: "pwm",
          side: 1,
          stroke: "#fbbf24",
          grid: { show: false },
          size: 42,
        },
      ],
      series: [
        { label: "Time" },
        {
          label: zh ? "温度 (°C)" : "Temp (°C)",
          scale: "temp",
          stroke: "#38bdf8",
          width: 2,
          fill: "rgba(56, 189, 248, 0.08)",
        },
        {
          label: zh ? "压力 (PSI)" : "PSI",
          scale: "temp",
          stroke: "#a78bfa",
          width: 1.75,
        },
        {
          label: zh ? "风扇 PWM" : "Fan PWM",
          scale: "pwm",
          stroke: "#fbbf24",
          width: 1.5,
          dash: [4, 3],
        },
      ],
    };

    const emptyData: uPlot.AlignedData = [[], [], [], []];
    const plot = new uPlot(opts, emptyData, el);
    plotRef.current = plot;

    const ro = new ResizeObserver(() => {
      if (containerRef.current && plotRef.current) {
        plotRef.current.setSize({
          width: Math.max(280, containerRef.current.clientWidth - 8),
          height: 195,
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      plot.destroy();
      plotRef.current = null;
    };
  }, [zh]);

  useEffect(() => {
    if (paused || !plotRef.current) return;
    if (!samples || samples.length === 0) {
      plotRef.current.setData([[], [], [], []]);
      return;
    }
    const xs = samples.map((s) => s.timestamp / 1000);
    const temps = samples.map((s) => s.temperatureC);
    const psis = samples.map((s) => s.pressurePsi);
    const pwms = samples.map((s) => s.fanPwm);
    plotRef.current.setData([xs, temps, psis, pwms]);
  }, [samples, paused]);

  return (
    <div className="flex flex-col rounded-xl border border-zinc-800 bg-[#11151d] p-3.5">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-cyan-400" />
          <span className="font-mono text-xs font-bold tracking-wide text-zinc-200">
            {zh ? "uPLOT 多通道数字示波器 (4Hz 实时遥测流)" : "uPLOT DIGITAL OSCILLOSCOPE (4Hz UART TELEMETRY)"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          className="flex items-center gap-1 rounded border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 font-mono text-[11px] text-zinc-300 hover:bg-zinc-700"
        >
          {paused ? <Play className="h-3 w-3 text-emerald-400" /> : <Pause className="h-3 w-3 text-amber-400" />}
          {paused ? (zh ? "继续采样" : "Resume") : (zh ? "冻结波形" : "Freeze")}
        </button>
      </div>
      <div ref={containerRef} className="w-full overflow-hidden rounded-lg bg-[#0b0e14] p-1" />
    </div>
  );
}
