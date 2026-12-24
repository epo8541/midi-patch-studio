import type { BankConfig, FootswitchConfig, MidiAction } from '../types/midi';
import type { CompiledWriteBatch } from './chocolatePlus';

/**
 * LIVTRA NEXFOOT NanoBridge SysEx API v01 Driver
 * Frame format:
 *   F0 7D 4E 42 01 CMD SEQ [PAYLOAD...] CHECKSUM F7
 * Checksum:
 *   (0x80 - (sum(VERSION + CMD + SEQ + PAYLOAD) & 0x7F)) & 0x7F
 */

let seqCounter = 1;
function nextSeq(): number {
  const s = seqCounter;
  seqCounter = seqCounter >= 0x7f ? 1 : seqCounter + 1;
  return s;
}

export function buildNanoBridgeFrame(cmd: number, payload: number[], seq?: number): Uint8Array {
  const s = seq ?? nextSeq();
  const version = 0x01;
  const domain = [version, cmd & 0x7f, s & 0x7f, ...payload.map((b) => b & 0x7f)];
  const sum = domain.reduce((acc, b) => acc + (b & 0x7f), 0);
  const checksum = (0x80 - (sum & 0x7f)) & 0x7f;

  return new Uint8Array([0xf0, 0x7d, 0x4e, 0x42, ...domain, checksum, 0xf7]);
}

export function buildNexfootPing(): Uint8Array {
  return buildNanoBridgeFrame(0x01, []);
}

export function buildNexfootGetInfo(): Uint8Array {
  return buildNanoBridgeFrame(0x02, []);
}

/**
 * Converts a FootswitchConfig's primary action into the 9-byte NEXFOOT assignment structure:
 *   TYPE CHANNEL DATA1 MIN MAX DEFAULT BEHAVIOR OUTPUTS TEMPLATE
 *   TYPE: 0 = CC, 1 = PC, 6 = Off
 *   BEHAVIOR: 0 = Absolute/Single, 1 = Toggle, 2 = Momentary, 3 = Pulse
 */
function encodeNexfootAssignment(sw: FootswitchConfig, primary?: MidiAction, secondary?: MidiAction): number[] {
  if (!primary) {
    return [6, 1, 0, 0, 127, 0, 0, 0x0f, 0];
  }

  const type = primary.type === 'CC' ? 0 : 1;
  const channel = Math.max(1, Math.min(16, primary.channel));
  const data1 = primary.type === 'CC' ? primary.data1 & 0x7f : 0;
  const maxVal = primary.type === 'CC' ? primary.data2 & 0x7f : primary.data1 & 0x7f;
  const minVal =
    primary.type === 'CC'
      ? (secondary?.data2 ?? 0) & 0x7f
      : 0;
  const defVal = maxVal;

  const behavior =
    sw.behavior === 'single' ? 0 : sw.behavior === 'toggle' ? 1 : 2;

  return [type, channel, data1, minVal, maxVal, defVal, behavior, 0x0f, 0];
}

function encodeAsciiLabel(label: string, maxLen = 8): number[] {
  const trimmed = label.slice(0, maxLen);
  const bytes: number[] = [];
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    bytes.push(code >= 0x20 && code <= 0x7e ? code : 0x20);
  }
  return bytes;
}

/**
 * Compiles a BankConfig into NEXFOOT Pedal-mode SET_PEDAL_ACTION (0x45) + SET_PEDAL_LABEL (0x47)
 * + SAVE_PRESET (0x12) SysEx frames.
 * Pedal preset = 1, Page = bank.index + 1 (1..32), FT = sw.index + 1 (1..4).
 */
export function compileNexfootBank(bank: BankConfig, pedalPreset = 1): CompiledWriteBatch {
  const frames: Uint8Array[] = [];
  const page = Math.max(1, Math.min(32, bank.index + 1));

  // 1. Ping to verify link
  frames.push(buildNexfootPing());

  // 2. Write FT1..FT4 actions and labels
  for (const sw of bank.switches) {
    const ft = Math.max(1, Math.min(4, sw.index + 1));
    const primary = sw.shortPress[0];
    const secondary = sw.longPress[0];
    const assignment = encodeNexfootAssignment(sw, primary, secondary);

    // SET_PEDAL_ACTION (0x45): PEDAL_PRESET PAGE FT [9 assignment fields] RESERVED(0)
    frames.push(buildNanoBridgeFrame(0x45, [pedalPreset, page, ft, ...assignment, 0]));

    // SET_PEDAL_LABEL (0x47): PEDAL_PRESET PAGE FT LEN [ASCII...]
    const labelBytes = encodeAsciiLabel(sw.name || `FT${ft}`);
    frames.push(buildNanoBridgeFrame(0x47, [pedalPreset, page, ft, labelBytes.length, ...labelBytes]));
  }

  // 3. SAVE_PRESET (0x12) to commit to flash
  frames.push(buildNanoBridgeFrame(0x12, []));

  return {
    description: `NEXFOOT Pedal Preset ${pedalPreset} / Page ${page} (${bank.name}) — ${frames.length} NanoBridge SysEx frames`,
    frames,
  };
}
