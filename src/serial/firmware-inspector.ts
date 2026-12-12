// ============================================================================
// Firmware Pre-Flight Inspector (Intel HEX / Motorola SREC / Raw Binary)
// Adapted from @yuanchilin/mcp-serial (MIT License) and typed for TypeScript
// ============================================================================

export type FirmwareKind = "hex" | "srec" | "bin" | "text" | "empty";

export interface AddressRange {
  start: number;
  end: number;
}

export interface FirmwareReport {
  kind: FirmwareKind;
  name?: string;
  size: number;
  bytes: number | null;
  entry: number | null;
  entryHex: string | null;
  records: number | null;
  addrWidth: number | null;
  ranges: AddressRange[];
  gaps: AddressRange[];
  errors: string[];
  warnings: string[];
  valid: boolean;
}

const FW_MAX_PARSE = 8 * 1024 * 1024;

export function fmtHexAddr(n: number): string {
  return "0x" + (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

function mergeRanges(list: AddressRange[]): { ranges: AddressRange[]; gaps: AddressRange[] } {
  const out: AddressRange[] = [];
  for (const r of list.slice().sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
    } else {
      out.push({ start: r.start, end: r.end });
    }
  }
  const gaps: AddressRange[] = [];
  for (let i = 1; i < out.length; i++) {
    gaps.push({ start: out[i - 1].end, end: out[i].start });
  }
  return { ranges: out, gaps };
}

export function sniffFirmwareBuffer(buf: Buffer): FirmwareKind {
  if (buf.length === 0) return "empty";
  const head = buf.subarray(0, Math.min(4096, buf.length));
  // Check for binary bytes (NUL or high non-UTF8 control bytes)
  let nonPrintable = 0;
  const checkLen = Math.min(256, head.length);
  for (let i = 0; i < checkLen; i++) {
    const c = head[i];
    if (c === 0) return "bin";
    if (c !== 9 && c !== 10 && c !== 13 && (c < 32 || c > 126)) {
      nonPrintable++;
    }
  }
  const s = head.toString("utf-8").replace(/^\uFEFF/, "").replace(/^[\s\r\n]+/, "");
  if (!s.trim()) return "empty";
  if (s[0] === ":") return "hex";
  if (/^S[0-9][0-9A-Fa-f]{2}/.test(s.slice(0, 4))) return "srec";
  return nonPrintable / Math.max(checkLen, 1) > 0.1 ? "bin" : "text";
}

function analyzeHexText(text: string) {
  const ranges: AddressRange[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/);
  let base = 0;
  let bytes = 0;
  let entry: number | null = null;
  let records = 0;
  let sawEof = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const no = i + 1;
    if (raw[0] !== ":") {
      errors.push(`Line ${no}: missing ':' prefix`);
      continue;
    }
    const hx = raw.slice(1);
    if (hx.length % 2 !== 0 || !/^[0-9A-Fa-f]+$/.test(hx)) {
      errors.push(`Line ${no}: invalid hexadecimal characters`);
      continue;
    }
    const b: number[] = [];
    for (let k = 0; k < hx.length; k += 2) {
      b.push(parseInt(hx.slice(k, k + 2), 16));
    }
    const len = b[0];
    const type = b[3];
    if (b.length !== len + 5) {
      errors.push(`Line ${no}: byte count (${len}) does not match record length (${b.length - 5})`);
      continue;
    }
    let sum = 0;
    for (const x of b) sum = (sum + x) & 0xff;
    if (sum !== 0) {
      errors.push(`Line ${no}: Intel HEX two's-complement checksum mismatch (residual 0x${sum.toString(16).toUpperCase()})`);
      continue;
    }
    const addr = (b[1] << 8) | b[2];
    if (type === 0x00) {
      records++;
      bytes += len;
      if (len > 0) ranges.push({ start: (base + addr) >>> 0, end: (base + addr + len) >>> 0 });
      else warnings.push(`Line ${no}: zero-length data record`);
    } else if (type === 0x01) {
      sawEof = true;
    } else if (type === 0x02) {
      base = (((b[4] << 8) | b[5]) * 16) >>> 0;
    } else if (type === 0x03) {
      entry = (((((b[4] << 8) | b[5]) << 4) + ((b[6] << 8) | b[7])) >>> 0);
    } else if (type === 0x04) {
      base = (((b[4] << 8) | b[5]) * 0x10000) >>> 0;
    } else if (type === 0x05) {
      entry = (((((b[4] << 8) | b[5]) << 16) | ((b[6] << 8) | b[7])) >>> 0);
    } else {
      warnings.push(`Line ${no}: uncommon record type 0x${type.toString(16)}`);
    }
  }
  if (!records) errors.push("No data records (type 0x00) found in Intel HEX image");
  if (records && !sawEof) warnings.push("Missing EOF record (:00000001FF)");
  return { bytes, entry, records, errors, warnings, ranges, addrWidth: 32 };
}

function analyzeSrecText(text: string) {
  const ranges: AddressRange[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/);
  let bytes = 0;
  let entry: number | null = null;
  let records = 0;
  let addrWidth: number | null = null;
  let declared: number | null = null;
  let sawEnd = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const no = i + 1;
    if (raw[0] !== "S") {
      errors.push(`Line ${no}: missing 'S' prefix`);
      continue;
    }
    const t = raw[1];
    if (!/[0-9]/.test(t) || t === "4") {
      errors.push(`Line ${no}: invalid/reserved SREC record type S${t}`);
      continue;
    }
    const body = raw.slice(2);
    if (!body.length || body.length % 2 !== 0 || !/^[0-9A-Fa-f]+$/.test(body)) {
      errors.push(`Line ${no}: invalid hexadecimal body`);
      continue;
    }
    const b: number[] = [];
    for (let k = 0; k < body.length; k += 2) b.push(parseInt(body.slice(k, k + 2), 16));
    if (b.length !== b[0] + 1) {
      errors.push(`Line ${no}: length field mismatch`);
      continue;
    }
    let sum = 0;
    for (let k = 0; k < b.length - 1; k++) sum += b[k];
    if (((~sum) & 0xff) !== b[b.length - 1]) {
      errors.push(`Line ${no}: SREC ones'-complement checksum error`);
      continue;
    }
    const aLen = t === "1" || t === "5" || t === "9" ? 2 : t === "2" || t === "6" || t === "8" ? 3 : 4;
    let addr = 0;
    for (let k = 1; k < 1 + aLen; k++) addr = (addr * 256 + b[k]) >>> 0;
    const data = b.slice(1 + aLen, b.length - 1);
    if (t === "1" || t === "2" || t === "3") {
      records++;
      const w = aLen * 8;
      if (addrWidth === null) addrWidth = w;
      else if (addrWidth !== w) warnings.push(`Mixed SREC address widths (${addrWidth}-bit and ${w}-bit)`);
      bytes += data.length;
      if (data.length) ranges.push({ start: addr, end: (addr + data.length) >>> 0 });
    } else if (t === "5" || t === "6") {
      declared = addr;
    } else if (t === "7" || t === "8" || t === "9") {
      entry = addr;
      sawEnd = true;
    }
  }
  if (!records) errors.push("No data records (S1/S2/S3) found in SREC image");
  if (records && !sawEnd) warnings.push("Missing S7/S8/S9 termination record");
  if (declared !== null && declared !== records) {
    warnings.push(`Record count mismatch: S5/S6 declared ${declared}, found ${records}`);
  }
  return { bytes, entry, records, errors, warnings, ranges, addrWidth };
}

export function inspectFirmwareBuffer(buf: Buffer, name?: string): FirmwareReport {
  const kind = sniffFirmwareBuffer(buf);
  if (kind !== "hex" && kind !== "srec") {
    return {
      kind,
      name,
      size: buf.length,
      bytes: kind === "empty" ? 0 : buf.length,
      entry: null,
      entryHex: null,
      records: null,
      addrWidth: null,
      ranges: [],
      gaps: [],
      errors: kind === "empty" ? ["Firmware image is empty (0 bytes)"] : [],
      warnings: kind === "bin" ? ["Raw binary (.bin) carries no base address or per-line checksum; target bootloader determines flash offset"] : [],
      valid: kind !== "empty",
    };
  }

  if (buf.length > FW_MAX_PARSE) {
    return {
      kind,
      name,
      size: buf.length,
      bytes: null,
      entry: null,
      entryHex: null,
      records: null,
      addrWidth: null,
      ranges: [],
      gaps: [],
      errors: [],
      warnings: ["Image exceeds 8 MB; header verified only"],
      valid: true,
    };
  }

  const text = buf.toString("utf-8");
  const raw = kind === "hex" ? analyzeHexText(text) : analyzeSrecText(text);
  const merged = mergeRanges(raw.ranges);
  return {
    kind,
    name,
    size: buf.length,
    bytes: raw.bytes,
    entry: raw.entry,
    entryHex: raw.entry !== null ? fmtHexAddr(raw.entry) : null,
    records: raw.records,
    addrWidth: raw.addrWidth,
    ranges: merged.ranges,
    gaps: merged.gaps,
    errors: raw.errors,
    warnings: raw.warnings,
    valid: raw.errors.length === 0,
  };
}

/** Generate a realistic STM32 Cortex-M4 Intel HEX firmware image (0x08000000 flash base) for testing/demos. */
export function generateSampleIntelHex(opts: { corruptChecksum?: boolean; versionTag?: string } = {}): string {
  const lines: string[] = [];
  const makeRecord = (addr16: number, type: number, data: number[], corrupt = false): string => {
    const bytes = [data.length & 0xff, (addr16 >> 8) & 0xff, addr16 & 0xff, type & 0xff, ...data];
    let sum = 0;
    for (const b of bytes) sum = (sum + b) & 0xff;
    let checksum = ((~sum + 1) & 0xff);
    if (corrupt) checksum = (checksum ^ 0x55) & 0xff;
    return ":" + [...bytes, checksum].map((x) => x.toString(16).toUpperCase().padStart(2, "0")).join("");
  };

  // Extended Linear Address 0x0800 (STM32 Flash base 0x08000000)
  lines.push(makeRecord(0x0000, 0x04, [0x08, 0x00]));
  const banner = Buffer.from(`STM32F4_FW_${opts.versionTag || "v2.4.0"}_SAFE_BOOT_IMAGE_OK!`, "ascii");
  for (let offset = 0; offset < 256; offset += 16) {
    const row: number[] = [];
    for (let j = 0; j < 16; j++) {
      const idx = offset + j;
      row.push(idx < banner.length ? banner[idx] : (0x20 + ((idx * 7) & 0x3f)));
    }
    const shouldCorrupt = Boolean(opts.corruptChecksum && offset === 64);
    lines.push(makeRecord(offset, 0x00, row, shouldCorrupt));
  }
  // Start Linear Address Record (Entry point 0x08000101 Thumb Reset_Handler)
  lines.push(makeRecord(0x0000, 0x05, [0x08, 0x00, 0x01, 0x01]));
  // EOF
  lines.push(":00000001FF");
  return lines.join("\r\n") + "\r\n";
}
