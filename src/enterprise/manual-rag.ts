// ============================================================================
// Hardware Datasheet & PLC Register Manual RAG Service
// Uses `unpdf` for real multi-page PDF text extraction + Node 24 SQLite WAL
// FTS5 BM25 (+ CJK substring fallback) for fast local hybrid retrieval.
// ============================================================================

import crypto from "node:crypto";
import { extractText } from "unpdf";
import type {
  EnterpriseSqliteStore,
  HardwareManualRecord,
  ManualSearchHit,
} from "./sqlite-store.js";

const BUILTIN_MODBUS_REFERENCE = `# Modbus TCP & Industrial VFD / IEC 62443 Quick Reference

## 1. Modbus Function Codes
- FC 01 (0x01): Read Coils (0x0000 - 0xFFFF)
- FC 02 (0x02): Read Discrete Inputs
- FC 03 (0x03): Read Holding Registers (40001+)
- FC 04 (0x04): Read Input Registers (30001+)
- FC 05 (0x05): Write Single Coil (0xFF00 = ON, 0x0000 = OFF)
- FC 06 (0x06): Write Single Holding Register
- FC 16 (0x10): Write Multiple Holding Registers

## 2. Inovance MD810 / Industrial VFD Safety Envelopes
- Register 40002 (offset 1): Frequency Command (scale 0.1 Hz). Safe operating band 22.0 Hz - 50.0 Hz.
- Slew-Rate Protection (变化率限幅): Limit single-step frequency delta to <= 10.0 Hz to prevent centrifugal pump water-hammer and VFD DC-bus overvoltage faults.
- Overpressure Relief (过压保护): Main chilled-water manifold pressure PT-101 safety relief limit is 6.20 bar.

## 3. IEC 62443 Zone & Conduit Access Control
- observer: Read-only telemetry & audit inspection; prohibited from coil/register writes.
- agent_operator: AI Agent runtime role; permitted within schema bounds, slew limits, and 60s digital twin validation.
- ot_supervisor: Human shift supervisor authorized to approve HITL coil/contactor trips and reset circuit breakers.`;

function chunkPlainText(
  text: string,
  pageNum: number,
  defaultSection: string,
  maxChars = 900,
  overlap = 120
): Array<{ pageNum: number; sectionTitle: string; content: string }> {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];

  const blocks = clean.split(/\n{2,}/);
  const out: Array<{ pageNum: number; sectionTitle: string; content: string }> = [];
  let currentSection = defaultSection;
  let acc = "";

  const flush = () => {
    const t = acc.trim();
    if (t) {
      out.push({ pageNum, sectionTitle: currentSection, content: t });
    }
    acc = t.length > overlap ? t.slice(-overlap) : "";
  };

  for (const blk of blocks) {
    const trimmed = blk.trim();
    if (!trimmed) continue;
    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/m);
    if (headingMatch && trimmed.length < 120) {
      if (acc.trim().length > 180) flush();
      currentSection = headingMatch[1].trim();
    }

    if (acc.length + trimmed.length + 2 <= maxChars) {
      acc = acc ? `${acc}\n\n${trimmed}` : trimmed;
    } else {
      if (acc.trim()) flush();
      if (trimmed.length <= maxChars) {
        acc = trimmed;
      } else {
        for (let i = 0; i < trimmed.length; i += maxChars - overlap) {
          out.push({
            pageNum,
            sectionTitle: currentSection,
            content: trimmed.slice(i, i + maxChars),
          });
        }
        acc = "";
      }
    }
  }
  if (acc.trim()) {
    out.push({ pageNum, sectionTitle: currentSection, content: acc.trim() });
  }
  return out;
}

export class ManualRagService {
  constructor(private readonly store: EnterpriseSqliteStore) {
    if (this.store.listManuals().length === 0) {
      const buf = Buffer.from(BUILTIN_MODBUS_REFERENCE, "utf-8");
      const chunks = chunkPlainText(BUILTIN_MODBUS_REFERENCE, 1, "Reference");
      this.store.insertManualWithChunks(
        {
          id: "ref-iec62443-modbus",
          title: "Modbus TCP & IEC 62443 Quick Reference",
          filename: "modbus-iec62443-ref.md",
          deviceModel: "Generic Modbus / VFD",
          mimeType: "text/markdown",
          pageCount: 1,
          sizeBytes: buf.length,
        },
        chunks
      );
    }
  }

  async ingestBuffer(input: {
    id?: string;
    buffer: Buffer;
    filename: string;
    title?: string;
    deviceModel?: string;
    mimeType?: string;
  }): Promise<HardwareManualRecord> {
    const filename = input.filename || "manual.txt";
    const isPdf =
      filename.toLowerCase().endsWith(".pdf") ||
      input.mimeType === "application/pdf";

    let pageCount = 1;
    const allChunks: Array<{ pageNum: number; sectionTitle: string; content: string }> = [];

    if (isPdf) {
      const parsed = await extractText(new Uint8Array(input.buffer), { mergePages: false });
      const pages = Array.isArray(parsed.text) ? parsed.text : [String(parsed.text || "")];
      pageCount = parsed.totalPages || pages.length || 1;
      for (let i = 0; i < pages.length; i++) {
        const pageChunks = chunkPlainText(pages[i] || "", i + 1, `Page ${i + 1}`);
        allChunks.push(...pageChunks);
      }
    } else {
      const text = input.buffer.toString("utf-8");
      allChunks.push(...chunkPlainText(text, 1, filename));
    }

    if (allChunks.length === 0) {
      throw new Error(`No extractable text found in '${filename}' (scanned image-only PDFs require OCR first).`);
    }

    const manualId =
      input.id?.trim() ||
      `man_${crypto.createHash("sha1").update(filename + Date.now()).digest("hex").slice(0, 10)}`;

    return this.store.insertManualWithChunks(
      {
        id: manualId,
        title: input.title?.trim() || filename.replace(/\.[^.]+$/, ""),
        filename,
        deviceModel: input.deviceModel?.trim() || "Hardware / PLC",
        mimeType: isPdf ? "application/pdf" : input.mimeType || "text/plain",
        pageCount,
        sizeBytes: input.buffer.length,
      },
      allChunks
    );
  }

  listManuals(): HardwareManualRecord[] {
    return this.store.listManuals();
  }

  deleteManual(id: string): boolean {
    return this.store.deleteManual(id);
  }

  search(query: string, opts: { manualId?: string; limit?: number } = {}): ManualSearchHit[] {
    return this.store.searchManualChunks(query, opts);
  }
}
