import type { BankConfig, FootswitchConfig, MidiAction } from '../types/midi';
import { parseSysExHex } from '../utils/sysex';
import type { CompiledWriteBatch } from './chocolatePlus';

/**
 * LIVTRA NEXFOOT NanoBridge SysEx API v01 Driver
 * Frame format:
 *   F0 7D 4E 42 01 CMD SEQ [PAYLOAD...] CHECKSUM F7
 * Checksum:
 *   (0x80 - (sum(VERSION + CMD + SEQ + PAYLOAD) & 0x7F)) & 0x7F
 *
 * Performance SysEx templates (CMD 0x37 SET_SYSEX_TEMPLATE):
 *   MIDI_PRESET(1..20) SLOT(1..4) VALUE_INDEX(7F=none) TOTAL_LO TOTAL_HI
 *   OFFSET_LO OFFSET_HI CHUNK_LENGTH CHUNK...(max 16 7-bit body bytes)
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
 * Builds SET_SYSEX_TEMPLATE (0x37) frames for a 7-bit SysEx body (bytes between F0 and F7).
 */
function buildSysExTemplateFrames(midiPreset: number, slot: number, body: number[]): Uint8Array[] {
  const frames: Uint8Array[] = [];
  const total = Math.min(128, body.length);
  const totalLo = total & 0x7f;
  const totalHi = (total >> 7) & 0x7f;
  const valueIndex = 0x7f; // No dynamic value substitution

  if (total === 0) {
    frames.push(buildNanoBridgeFrame(0x37, [midiPreset, slot, valueIndex, 0, 0, 0, 0, 0]));
    return frames;
  }

  for (let offset = 0; offset < total; offset += 16) {
    const chunk = body.slice(offset, Math.min(total, offset + 16));
    const offLo = offset & 0x7f;
    const offHi = (offset >> 7) & 0x7f;
    frames.push(
      buildNanoBridgeFrame(0x37, [
        midiPreset,
        slot,
        valueIndex,
        totalLo,
        totalHi,
        offLo,
        offHi,
        chunk.length,
        ...chunk,
      ])
    );
  }
  return frames;
}

/**
 * Converts a FootswitchConfig's primary action into the 9-byte NEXFOOT assignment structure:
 *   TYPE CHANNEL DATA1 MIN MAX DEFAULT BEHAVIOR OUTPUTS TEMPLATE
 *   TYPE: 0 = CC, 1 = PC, 5 = SysEx template, 6 = Off
 *   BEHAVIOR: 0 = Absolute/Single, 1 = Toggle, 2 = Momentary, 3 = Pulse
 */
function encodeNexfootAssignment(
  sw: FootswitchConfig,
  primary?: MidiAction,
  secondary?: MidiAction,
  sysexSlotA = 0,
  sysexSlotB = 0
): number[] {
  if (!primary) {
    return [6, 1, 0, 0, 127, 0, 0, 0x0f, 0];
  }

  const behavior =
    sw.behavior === 'single' ? 0 : sw.behavior === 'toggle' ? 1 : 2;

  if (primary.type === 'SYSEX') {
    if (sysexSlotA <= 0) {
      return [6, 1, 0, 0, 127, 0, 0, 0x0f, 0];
    }
    // For SysEx gate/toggle: TEMPLATE selects State A slot (1..4), DATA1 selects State B slot (1..4 or 0)
    return [5, 1, sysexSlotB, 0, 127, 127, behavior, 0x0f, sysexSlotA];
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
 * Compiles a BankConfig into NEXFOOT Pedal-mode SET_SYSEX_TEMPLATE (0x37) +
 * SET_PEDAL_ACTION (0x45) + SET_PEDAL_LABEL (0x47) + SAVE_PRESET (0x12) SysEx frames.
 * Pedal preset = 1, Page = bank.index + 1 (1..32), FT = sw.index + 1 (1..4).
 */
export function compileNexfootBank(bank: BankConfig, pedalPreset = 1): CompiledWriteBatch {
  const frames: Uint8Array[] = [];
  const page = Math.max(1, Math.min(32, bank.index + 1));

  // 1. Ping to verify link
  frames.push(buildNexfootPing());

  // 2. Allocate up to 4 SysEx template slots (1..4) for switches using SysEx
  let nextSlot = 1;
  const switchSlots = new Map<number, { slotA: number; slotB: number }>();

  for (const sw of bank.switches) {
    const primary = sw.shortPress[0];
    const secondary = sw.longPress[0];
    let slotA = 0;
    let slotB = 0;

    if (primary?.type === 'SYSEX' && nextSlot <= 4) {
      const parsedA = parseSysExHex(primary.sysexHex);
      if (parsedA.valid) {
        slotA = nextSlot++;
        frames.push(...buildSysExTemplateFrames(pedalPreset, slotA, parsedA.body));
      }
    }

    if (sw.behavior !== 'single' && secondary?.type === 'SYSEX' && nextSlot <= 4) {
      const parsedB = parseSysExHex(secondary.sysexHex);
      if (parsedB.valid) {
        slotB = nextSlot++;
        frames.push(...buildSysExTemplateFrames(pedalPreset, slotB, parsedB.body));
      }
    }

    switchSlots.set(sw.index, { slotA, slotB });
  }

  // 3. Write FT1..FT4 actions and labels
  for (const sw of bank.switches) {
    const ft = Math.max(1, Math.min(4, sw.index + 1));
    const primary = sw.shortPress[0];
    const secondary = sw.longPress[0];
    const slots = switchSlots.get(sw.index) ?? { slotA: 0, slotB: 0 };
    const assignment = encodeNexfootAssignment(sw, primary, secondary, slots.slotA, slots.slotB);

    // SET_PEDAL_ACTION (0x45): PEDAL_PRESET PAGE FT [9 assignment fields] RESERVED(0)
    frames.push(buildNanoBridgeFrame(0x45, [pedalPreset, page, ft, ...assignment, 0]));

    // SET_PEDAL_LABEL (0x47): PEDAL_PRESET PAGE FT LEN [ASCII...]
    const labelBytes = encodeAsciiLabel(sw.name || `FT${ft}`);
    frames.push(buildNanoBridgeFrame(0x47, [pedalPreset, page, ft, labelBytes.length, ...labelBytes]));
  }

  // 4. SAVE_PRESET (0x12) to commit to flash
  frames.push(buildNanoBridgeFrame(0x12, []));

  return {
    description: `NEXFOOT Pedal Preset ${pedalPreset} / Page ${page} (${bank.name}) — ${frames.length} NanoBridge SysEx frames`,
    frames,
  };
}
