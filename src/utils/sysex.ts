export interface ParsedSysEx {
  valid: boolean;
  bytes: number[]; // Full F0 ... F7 bytes
  body: number[];  // Inner 7-bit bytes (without F0 / F7)
  error?: string;
}

/**
 * Parse and validate a hex SysEx string such as "F0 41 10 00 00 00 4F 12 ... F7".
 */
export function parseSysExHex(raw?: string): ParsedSysEx {
  const cleaned = (raw ?? '').trim().replace(/[,;:\n\r\t]+/g, ' ');
  if (!cleaned) {
    return { valid: false, bytes: [], body: [], error: 'SysEx を入力してください (例: F0 7E 7F 06 01 F7)' };
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const bytes: number[] = [];

  for (const tok of tokens) {
    const normalized = tok.replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{1,2}$/.test(normalized)) {
      return { valid: false, bytes: [], body: [], error: `不正な16進数: "${tok}"` };
    }
    bytes.push(parseInt(normalized, 16));
  }

  if (bytes.length < 3) {
    return { valid: false, bytes: [], body: [], error: '最低 3 バイト必要です (F0 ... F7)' };
  }
  if (bytes[0] !== 0xf0 || bytes[bytes.length - 1] !== 0xf7) {
    return { valid: false, bytes: [], body: [], error: 'F0 で始まり F7 で終わる必要があります' };
  }
  if (bytes.length > 128) {
    return { valid: false, bytes: [], body: [], error: `最大 128 バイトまでです (現在 ${bytes.length}B)` };
  }

  const body = bytes.slice(1, -1);
  const invalidBody = body.find((b) => b > 0x7f);
  if (invalidBody !== undefined) {
    return {
      valid: false,
      bytes: [],
      body: [],
      error: `F0/F7 の間は 00〜7F のみ有効です (0x${invalidBody.toString(16).toUpperCase()})`,
    };
  }

  return { valid: true, bytes, body };
}
