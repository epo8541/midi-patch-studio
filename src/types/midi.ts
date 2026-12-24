export type ControllerId = 'chocolate-plus' | 'nexfoot';

export type EffectorId = 'gt-1000core' | 'pocket-master' | 'pocket-amp';

export type TransportType = 'usb' | 'ble' | 'demo';

export type MidiMessageType = 'PC' | 'CC' | 'SYSEX';

export type SwitchBehavior = 'single' | 'toggle' | 'momentary';

export interface MidiAction {
  id: string;
  type: MidiMessageType;
  channel: number; // 1..16 (unused for SYSEX)
  data1: number; // PC number (0..127) or CC number (0..127)
  data2: number; // CC value (0..127), unused for PC/SYSEX
  sysexHex?: string; // Hex string e.g. "F0 41 10 ... F7"
  bankSelectMsb?: number; // Optional CC#0 before PC (e.g. GT-1000CORE >128)
  bankSelectLsb?: number; // Optional CC#32 before PC
  label?: string;
}

export interface FootswitchConfig {
  index: number; // 0..3 (A..D or FT1..FT4)
  name: string;
  behavior: SwitchBehavior;
  shortPress: MidiAction[];
  longPress: MidiAction[]; // Used as "Off" state in toggle mode or long-press
}

export interface BankConfig {
  index: number; // 0-based bank/page index
  name: string;
  switches: FootswitchConfig[];
}

export interface PatchProject {
  version: number;
  controller: ControllerId;
  effector: EffectorId;
  midiChannel: number;
  banks: BankConfig[];
}

export interface EffectorPresetOption {
  label: string;
  category: 'patch' | 'fx' | 'utility';
  type: MidiMessageType;
  data1: number;
  data2: number;
  offData2?: number;
  sysexHex?: string;
  offSysexHex?: string;
  bankSelectMsb?: number;
  bankSelectLsb?: number;
  description?: string;
}

export interface EffectorProfile {
  id: EffectorId;
  name: string;
  brand: string;
  defaultChannel: number;
  supportedChannels: number[];
  channelNote: string;
  description: string;
  patchCount: number;
  ccLabels?: Record<number, string>;
  formatPatchName: (patchIndex: number) => string;
  buildPatchAction: (patchIndex: number, channel: number) => MidiAction;
  presets: EffectorPresetOption[];
}

export interface LogEntry {
  id: string;
  timestamp: string;
  direction: 'tx' | 'rx' | 'info' | 'error';
  message: string;
  hex?: string;
}
