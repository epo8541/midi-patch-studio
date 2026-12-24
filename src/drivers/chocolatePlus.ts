import type { BankConfig, FootswitchConfig, MidiAction } from '../types/midi';
import { parseSysExHex } from '../utils/sysex';

/**
 * M-VAVE Chocolate Plus SysEx Protocol Driver
 * Based on reverse-engineered Chocolate Plus (FC2) protocol:
 *   F0 00 32 | type | c | n 00 00 02 | addr(4x7bit LE) | len<<4(4x7bit LE) | payload(7-bit packed) | F7
 *   Global mode byte 0: 3 = Advanced Custom Mode
 *   Button records: 417 bytes each starting at 93 + 417 * (4 * bank + button):
 *     [0]       mode (0 = single step, 1 = single step A/B toggle, 2 = press/release momentary)
 *     [1..80]   midiCodeA (16 x 5 bytes; type: 0=PC, 1=CC, 2=NoteOn, 3=NoteOff, 4=SysEx)
 *     [81..160] midiCodeB (16 x 5 bytes)
 *     [161..288] sysExA (128 bytes)
 *     [289..416] sysExB (128 bytes)
 *   Flash page size: 256 bytes (writes must not cross 256-byte page boundaries)
 */

export const CHOCOLATE_DISCOVERY_SYSEX = new Uint8Array([
  0xf0, 0x00, 0x32, 0x45, 0x00, 0x00, 0x00, 0x40, 0x7f, 0xf7,
]);

function encode7BitLE4(value: number): number[] {
  return [
    value & 0x7f,
    (value >> 7) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 21) & 0x7f,
  ];
}

function pack7BitStream(bytes: number[]): number[] {
  const out: number[] = [];
  let bitBuf = 0;
  let bitCount = 0;
  for (const b of bytes) {
    bitBuf |= (b & 0xff) << bitCount;
    bitCount += 8;
    while (bitCount >= 7) {
      out.push(bitBuf & 0x7f);
      bitBuf >>= 7;
      bitCount -= 7;
    }
  }
  if (bitCount > 0) {
    out.push(bitBuf & 0x7f);
  }
  return out;
}

function buildChocolateWriteFrame(addr: number, data: number[]): Uint8Array {
  const addrBytes = [addr & 0xff, (addr >> 8) & 0xff, (addr >> 16) & 0xff, (addr >> 24) & 0xff];
  const len = data.length;
  const lenBytes = [len & 0xff, (len >> 8) & 0xff, (len >> 16) & 0xff, (len >> 24) & 0xff];

  const sumAddr = addrBytes.reduce((a, b) => a + b, 0);
  const sumLen = lenBytes.reduce((a, b) => a + b, 0);
  const sumData = data.reduce((a, b) => a + (b & 0xff), 0);
  const checksum = (0xfb - sumAddr - sumLen - sumData) & 0xff;

  const v = 8 + len;
  const c = 0x01 | ((v & 0x0f) << 3);
  const n = (v >> 4) & 0x7f;

  const packedPayload = pack7BitStream([...data, checksum]);

  return new Uint8Array([
    0xf0,
    0x00,
    0x32,
    0x09, // Write command
    c,
    n,
    0x00,
    0x00,
    0x02,
    ...encode7BitLE4(addr),
    ...encode7BitLE4(len << 4),
    ...packedPayload,
    0xf7,
  ]);
}

/**
 * Splits a write across 256-byte flash page boundaries as required by Chocolate Plus.
 */
function buildPageSafeWrites(startAddr: number, data: number[]): Uint8Array[] {
  const frames: Uint8Array[] = [];
  let offset = 0;
  while (offset < data.length) {
    const currAddr = startAddr + offset;
    const pageOffset = currAddr & 0xff;
    const remainingInPage = 256 - pageOffset;
    const remaining = data.length - offset;

    let chunkSize = Math.min(remaining, remainingInPage, 64);
    if (pageOffset === 0 && chunkSize === 256) {
      chunkSize = 1;
    }

    frames.push(buildChocolateWriteFrame(currAddr, data.slice(offset, offset + chunkSize)));
    offset += chunkSize;
  }
  return frames;
}

function expandMidiActions(actions: MidiAction[]): { slots: number[][]; sysexBytes: number[] } {
  const slots: number[][] = [];
  let sysexBytes: number[] = [];

  for (const act of actions) {
    const ch = Math.max(0, Math.min(15, act.channel - 1));
    if (act.type === 'SYSEX') {
      const parsed = parseSysExHex(act.sysexHex);
      if (parsed.valid) {
        slots.push([1, 0, 4, 0, 0]); // type 4 = SysEx
        if (sysexBytes.length === 0) {
          sysexBytes = parsed.bytes.slice(0, 128);
        }
      }
    } else if (act.type === 'PC') {
      if (act.bankSelectMsb !== undefined) {
        slots.push([1, ch, 1, 0, act.bankSelectMsb & 0x7f]);
      }
      if (act.bankSelectLsb !== undefined) {
        slots.push([1, ch, 1, 32, act.bankSelectLsb & 0x7f]);
      }
      slots.push([1, ch, 0, act.data1 & 0x7f, 0]);
    } else {
      slots.push([1, ch, 1, act.data1 & 0x7f, act.data2 & 0x7f]);
    }
  }
  return { slots: slots.slice(0, 16), sysexBytes };
}

/**
 * Encodes a FootswitchConfig into a 417-byte Chocolate Plus Advanced Custom button record.
 */
function encodeChocolatePlusButtonRecord(sw: FootswitchConfig): { record: number[]; hasSysEx: boolean } {
  const record = new Array<number>(417).fill(0);
  // Byte 0: Working mode (0 = single step, 1 = toggle A/B, 2 = press/release momentary)
  record[0] = sw.behavior === 'single' ? 0 : sw.behavior === 'toggle' ? 1 : 2;

  const list1 = expandMidiActions(sw.shortPress);
  list1.slots.forEach((slot, idx) => {
    const base = 1 + idx * 5;
    for (let i = 0; i < 5; i++) record[base + i] = slot[i];
  });
  list1.sysexBytes.forEach((b, idx) => {
    record[161 + idx] = b;
  });

  const list2 = expandMidiActions(sw.longPress);
  list2.slots.forEach((slot, idx) => {
    const base = 81 + idx * 5;
    for (let i = 0; i < 5; i++) record[base + i] = slot[i];
  });
  list2.sysexBytes.forEach((b, idx) => {
    record[289 + idx] = b;
  });

  const hasSysEx = list1.sysexBytes.length > 0 || list2.sysexBytes.length > 0;
  return { record, hasSysEx };
}

export interface CompiledWriteBatch {
  description: string;
  frames: Uint8Array[];
}

export function compileChocolatePlusBank(bank: BankConfig): CompiledWriteBatch {
  const frames: Uint8Array[] = [];

  // 1. Set Global Mode = 3 (Advanced Custom Mode) at blob address 0
  frames.push(buildChocolateWriteFrame(0, [3]));

  // 2. Write each of the 4 switches (A..D) for this bank (group)
  for (const sw of bank.switches) {
    const recordAddr = 93 + 417 * (4 * bank.index + sw.index);
    const { record, hasSysEx } = encodeChocolatePlusButtonRecord(sw);
    // Write full 417 bytes when SysEx payload is used, otherwise first 161 bytes
    const writeSlice = hasSysEx ? record : record.slice(0, 161);
    frames.push(...buildPageSafeWrites(recordAddr, writeSlice));
  }

  return {
    description: `Chocolate Plus Bank ${bank.index + 1} (${bank.name}) — ${frames.length} SysEx frames`,
    frames,
  };
}
