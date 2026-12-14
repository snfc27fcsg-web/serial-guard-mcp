// ============================================================================
// Multi-Protocol Industrial Hardware Frame Decoder & Modbus RTU CRC-16 Engine
// Supports: Modbus RTU (Binary CRC-16), Modbus ASCII (LRC), Marlin/CNC G-code,
//           IEEE 488.2 SCPI Bench Instruments, and MCU UART Control Commands
// ============================================================================

export type HardwareProtocolKind =
  | "modbus-rtu"
  | "modbus-ascii"
  | "gcode"
  | "scpi"
  | "uart-cmd"
  | "xmodem"
  | "unknown";

export interface DecodedHardwareCommand {
  protocol: HardwareProtocolKind;
  isMutating: boolean;
  raw: string;
  rawUpper: string;
  // UART / MCU extracted fields
  verb: string;
  target: string;
  pwm: number | null;
  servo: number | null;
  relay: number | null;
  // Modbus RTU / ASCII extracted fields
  modbus: {
    slaveId: number;
    funcCode: number;
    address: number; // 0-based protocol address (e.g. 0x0002 -> Holding Reg 40003 / Coil 00003)
    register4x: number; // 40001 + address
    value: number | null;
    values: number[];
    crcValid: boolean;
  } | null;
  // 3D Printer / CNC G-code extracted fields
  gcode: {
    code: string; // e.g. M104, M109, M112, G0, G1
    S: number | null; // Temperature / Spindle / Fan value
    X: number | null;
    Y: number | null;
    Z: number | null;
    F: number | null;
  } | null;
  // SCPI Programmable Power Supply / Instrument extracted fields
  scpi: {
    header: string;
    isQuery: boolean;
    voltage: number | null;
    current: number | null;
    outputOn: boolean | null;
  } | null;
}

/** Standard IEEE CRC-16/MODBUS (polynomial 0xA001, init 0xFFFF, little-endian wire order) */
export function crc16Modbus(buf: Buffer): number {
  let crc = 0xffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x0001) !== 0 ? (crc >> 1) ^ 0xa001 : crc >> 1;
    }
  }
  return crc & 0xffff;
}

/** Build a binary Modbus RTU request frame with appended little-endian CRC-16 */
export function buildModbusRtuFrame(pduWithoutCrc: number[]): Buffer {
  const body = Buffer.from(pduWithoutCrc.map((b) => b & 0xff));
  const crc = crc16Modbus(body);
  return Buffer.concat([body, Buffer.from([crc & 0xff, (crc >> 8) & 0xff])]);
}

/** Modbus ASCII two's-complement Longitudinal Redundancy Check (LRC) */
export function lrcModbusAscii(bytes: number[]): number {
  let sum = 0;
  for (const b of bytes) sum = (sum + b) & 0xff;
  return ((~sum + 1) & 0xff);
}

/** Parse hex byte string like "01 06 00 02 00 00 28 0A" or "0x01,0x06,..." if valid hex bytes */
export function tryParseHexBytes(input: string): Buffer | null {
  const trimmed = input.trim();
  // Match either space/comma-separated hex pairs ("01 06 00 02...") or "HEX:01060002..."
  const prefixed = trimmed.toUpperCase().startsWith("HEX:") ? trimmed.slice(4).trim() : null;
  const candidate = prefixed ?? trimmed;
  if (prefixed !== null) {
    const clean = candidate.replace(/[\s,_-]+/g, "");
    if (clean.length >= 8 && clean.length % 2 === 0 && /^[0-9A-Fa-f]+$/.test(clean)) {
      return Buffer.from(clean, "hex");
    }
  }
  // Space-separated pairs: at least 4 bytes (e.g. "01 06 00 02 00 00 28 0A")
  if (/^(?:0x)?[0-9A-Fa-f]{2}(?:[\s,]+(?:0x)?[0-9A-Fa-f]{2}){3,}$/.test(trimmed)) {
    const parts = trimmed.split(/[\s,]+/).map((p) => parseInt(p.replace(/^0x/i, ""), 16));
    return Buffer.from(parts);
  }
  return null;
}

function decodeModbusPdu(slaveId: number, pdu: Buffer, crcValid: boolean): DecodedHardwareCommand["modbus"] {
  if (pdu.length < 5) return null;
  const funcCode = pdu[0];
  const address = (pdu[1] << 8) | pdu[2];
  let value: number | null = null;
  const values: number[] = [];

  if (funcCode === 0x05) {
    // Write Single Coil: 0xFF00 = ON (1), 0x0000 = OFF (0)
    const rawVal = (pdu[3] << 8) | pdu[4];
    value = rawVal === 0xff00 ? 1 : rawVal === 0x0000 ? 0 : rawVal;
    values.push(value);
  } else if (funcCode === 0x06) {
    // Write Single Holding Register
    value = (pdu[3] << 8) | pdu[4];
    values.push(value);
  } else if (funcCode === 0x10 && pdu.length >= 6) {
    // Write Multiple Holding Registers: [0x10][addrHi][addrLo][qtyHi][qtyLo][byteCount][data...]
    const byteCount = pdu[5];
    for (let i = 0; i + 1 < byteCount && 6 + i + 1 < pdu.length; i += 2) {
      values.push((pdu[6 + i] << 8) | pdu[6 + i + 1]);
    }
    value = values[0] ?? null;
  } else if (funcCode === 0x0f && pdu.length >= 7) {
    // Write Multiple Coils
    value = pdu[6];
    values.push(value);
  } else {
    // Read Holding/Input/Coils (0x01..0x04)
    value = (pdu[3] << 8) | pdu[4];
  }

  return {
    slaveId,
    funcCode,
    address,
    register4x: 40001 + address,
    value,
    values,
    crcValid,
  };
}

export function decodeHardwareCommand(rawInput: string, toolName = "serial_send"): DecodedHardwareCommand {
  const raw = (rawInput || "").trim();
  const norm = raw.replace(/\s+/g, " ").toUpperCase();

  const base: DecodedHardwareCommand = {
    protocol: "unknown",
    isMutating: false,
    raw,
    rawUpper: norm,
    verb: "",
    target: "",
    pwm: null,
    servo: null,
    relay: null,
    modbus: null,
    gcode: null,
    scpi: null,
  };

  if (toolName === "serial_xmodem_send" || toolName === "serial_send_file") {
    return { ...base, protocol: "xmodem", isMutating: true, verb: "FLASH", target: "BOOTLOADER" };
  }

  if (!raw) return base;

  // 1. Check Binary Modbus RTU Hex Frame (e.g. "01 06 00 02 00 00 28 0A" or "HEX:010600020000280A")
  const hexBuf = tryParseHexBytes(raw);
  if (hexBuf && hexBuf.length >= 8) {
    const body = hexBuf.subarray(0, hexBuf.length - 2);
    const rxCrc = hexBuf[hexBuf.length - 2] | (hexBuf[hexBuf.length - 1] << 8);
    const expectedCrc = crc16Modbus(body);
    const crcValid = rxCrc === expectedCrc;
    const mb = decodeModbusPdu(hexBuf[0], body.subarray(1), crcValid);
    if (mb) {
      const isWrite = [0x05, 0x06, 0x0f, 0x10].includes(mb.funcCode);
      return {
        ...base,
        protocol: "modbus-rtu",
        isMutating: isWrite,
        verb: isWrite ? "MODBUS_WRITE" : "MODBUS_READ",
        target: `REG_${mb.register4x}`,
        relay: mb.address === 2 ? mb.value : null,
        servo: mb.address === 1 ? mb.value : null,
        pwm: mb.address === 4 ? mb.value : null,
        modbus: mb,
      };
    }
  }

  // 2. Check Modbus ASCII Frame (`:SSFFAAAADDDDLRC`)
  const asciiMatch = norm.match(/^:([0-9A-F]{2})([0-9A-F]+)$/);
  if (asciiMatch && asciiMatch[2].length >= 10 && asciiMatch[2].length % 2 === 0) {
    const fullHex = asciiMatch[1] + asciiMatch[2];
    const bytes: number[] = [];
    for (let i = 0; i < fullHex.length; i += 2) {
      bytes.push(parseInt(fullHex.slice(i, i + 2), 16));
    }
    const rxLrc = bytes[bytes.length - 1];
    const calcLrc = lrcModbusAscii(bytes.slice(0, -1));
    const mb = decodeModbusPdu(bytes[0], Buffer.from(bytes.slice(1, -1)), rxLrc === calcLrc);
    if (mb) {
      const isWrite = [0x05, 0x06, 0x0f, 0x10].includes(mb.funcCode);
      return {
        ...base,
        protocol: "modbus-ascii",
        isMutating: isWrite,
        verb: isWrite ? "MODBUS_WRITE" : "MODBUS_READ",
        target: `REG_${mb.register4x}`,
        relay: mb.address === 2 ? mb.value : null,
        servo: mb.address === 1 ? mb.value : null,
        pwm: mb.address === 4 ? mb.value : null,
        modbus: mb,
      };
    }
  }

  // 3. Check 3D Printer / CNC G-code (G0, G1, G28, M104, M109, M140, M190, M106, M107, M112)
  const gcodeMatch = norm.match(/^([GM]\d{1,3})(?:\s+(.*))?$/);
  if (gcodeMatch) {
    const code = gcodeMatch[1];
    const rest = gcodeMatch[2] || "";
    const extractParam = (letter: string): number | null => {
      const pm = rest.match(new RegExp(`\\b${letter}(-?\\d+(?:\\.\\d+)?)\\b`));
      return pm ? Number(pm[1]) : null;
    };
    const S = extractParam("S");
    const isReadOnlyGcode = ["M105", "M114", "M115", "M503"].includes(code);
    return {
      ...base,
      protocol: "gcode",
      isMutating: !isReadOnlyGcode,
      verb: code,
      target: code.startsWith("M10") ? "HOTEND" : code.startsWith("M14") || code.startsWith("M19") ? "HEATED_BED" : "MOTION",
      pwm: code === "M106" ? S : code === "M107" ? 0 : null,
      relay: code === "M112" || code === "M81" ? 0 : null,
      gcode: {
        code,
        S,
        X: extractParam("X"),
        Y: extractParam("Y"),
        Z: extractParam("Z"),
        F: extractParam("F"),
      },
    };
  }

  // 4. Check IEEE 488.2 / SCPI Bench Instrument Commands (*IDN?, *RST, SOUR:VOLT 12.5, OUTP OFF)
  if (/^(\*[A-Z]{2,}\??|[A-Z]{3,}(?::[A-Z0-9]+)+\??(?:\s+.*)?)$/.test(norm) || /^OUTP(?:UT)?(?::STAT(?:E)?)?\s+(ON|OFF|0|1)$/.test(norm)) {
    const isQuery = norm.includes("?");
    const tokens = norm.split(" ");
    const header = tokens[0];
    const arg = tokens[1] ?? "";
    const voltMatch = header.includes("VOLT") && !isQuery ? Number(arg) : null;
    const currMatch = header.includes("CURR") && !isQuery ? Number(arg) : null;
    let outputOn: boolean | null = null;
    if (/^OUTP/.test(header) && !isQuery) {
      outputOn = arg === "ON" || arg === "1";
    }
    if (header === "*RST") outputOn = false;
    return {
      ...base,
      protocol: "scpi",
      isMutating: !isQuery,
      verb: header,
      target: "INSTRUMENT",
      relay: outputOn === null ? null : outputOn ? 1 : 0,
      scpi: {
        header,
        isQuery,
        voltage: voltMatch !== null && Number.isFinite(voltMatch) ? voltMatch : null,
        current: currMatch !== null && Number.isFinite(currMatch) ? currMatch : null,
        outputOn,
      },
    };
  }

  // 5. MCU UART Control Commands (SET PWM, SET SERVO, SET RELAY, WRITE REG, ESTOP, REBOOT, BOOT XMODEM)
  let m: RegExpMatchArray | null;
  if ((m = norm.match(/^SET PWM (\d+)\b/))) {
    return { ...base, protocol: "uart-cmd", isMutating: true, verb: "SET", target: "PWM", pwm: Number(m[1]) };
  }
  if ((m = norm.match(/^SET SERVO (\d+)\b/))) {
    return { ...base, protocol: "uart-cmd", isMutating: true, verb: "SET", target: "SERVO", servo: Number(m[1]) };
  }
  if ((m = norm.match(/^SET RELAY (0|1|ON|OFF)\b/))) {
    const v = m[1] === "1" || m[1] === "ON" ? 1 : 0;
    return { ...base, protocol: "uart-cmd", isMutating: true, verb: "SET", target: "RELAY", relay: v };
  }
  if ((m = norm.match(/^SET HEAT (0|1|ON|OFF)\b/))) {
    return { ...base, protocol: "uart-cmd", isMutating: true, verb: "SET", target: "HEAT" };
  }
  if ((m = norm.match(/^WRITE REG (\d+) (\d+)\b/))) {
    const reg = Number(m[1]);
    const val = Number(m[2]);
    return {
      ...base,
      protocol: "modbus-ascii",
      isMutating: true,
      verb: "MODBUS_WRITE",
      target: `REG_${reg}`,
      servo: reg === 40002 ? val : null,
      relay: reg === 40003 ? val : null,
      pwm: reg === 40005 ? val : null,
      modbus: {
        slaveId: 1,
        funcCode: 0x06,
        address: Math.max(0, reg - 40001),
        register4x: reg,
        value: val,
        values: [val],
        crcValid: true,
      },
    };
  }
  if (/^(ESTOP|REBOOT|RESET|POWEROFF)\b/.test(norm)) {
    return { ...base, protocol: "uart-cmd", isMutating: true, verb: norm.split(" ")[0], target: "RELAY", relay: 0 };
  }
  if (/^(BOOT XMODEM|XMODEM|OLED)\b/.test(norm)) {
    return { ...base, protocol: "uart-cmd", isMutating: true, verb: norm.split(" ")[0], target: "MCU" };
  }
  if (/^(AT|STATUS|HELP|\?|READ REGS)\b/.test(norm)) {
    return { ...base, protocol: "uart-cmd", isMutating: false, verb: norm.split(" ")[0], target: "STATUS" };
  }

  // Unknown serial write is conservatively treated as mutating so rate limits & GPIO WP locks still protect the bus
  return {
    ...base,
    protocol: "uart-cmd",
    isMutating: true,
    verb: norm.split(" ")[0] || "RAW",
    target: "UART",
  };
}
