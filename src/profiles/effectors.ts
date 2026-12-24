import type { EffectorId, EffectorProfile, MidiAction } from '../types/midi';

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

const ALL_CHANNELS = Array.from({ length: 16 }, (_, i) => i + 1);

export const EFFECTOR_PROFILES: Record<EffectorId, EffectorProfile> = {
  'gt-1000core': {
    id: 'gt-1000core',
    name: 'GT-1000CORE',
    brand: 'BOSS',
    defaultChannel: 1,
    supportedChannels: ALL_CHANNELS,
    channelNote: 'CH 1–16 対応（本体 RX CHANNEL に合わせて選択）',
    description: 'User Patch U001–U250 (Bank CC#0/32 + PC) & Assign CC#1–31 / 64–95',
    patchCount: 250,
    ccLabels: {
      1: 'Assign 1',
      2: 'Assign 2',
      3: 'Assign 3',
      4: 'Assign 4',
      5: 'Assign 5',
      6: 'Assign 6',
      7: 'Assign 7',
      8: 'Assign 8',
      64: 'Tap Tempo',
      65: 'Tuner',
      80: 'Manual Mode',
    },
    formatPatchName: (idx: number) => `U${String(idx + 1).padStart(3, '0')}`,
    buildPatchAction: (idx: number, channel: number): MidiAction => {
      const bank = Math.floor(idx / 128);
      const pc = idx % 128;
      return {
        id: uid('gt-pc'),
        type: 'PC',
        channel,
        data1: pc,
        data2: 0,
        bankSelectMsb: bank > 0 ? bank : undefined,
        bankSelectLsb: bank > 0 ? 0 : undefined,
        label: `Patch U${String(idx + 1).padStart(3, '0')}`,
      };
    },
    presets: [
      { label: 'Patch U001', category: 'patch', type: 'PC', data1: 0, data2: 0, description: 'User Patch 001' },
      { label: 'Patch U002', category: 'patch', type: 'PC', data1: 1, data2: 0, description: 'User Patch 002' },
      { label: 'Patch U003', category: 'patch', type: 'PC', data1: 2, data2: 0, description: 'User Patch 003' },
      { label: 'Patch U004', category: 'patch', type: 'PC', data1: 3, data2: 0, description: 'User Patch 004' },
      { label: 'Assign 1 (CC#1)', category: 'fx', type: 'CC', data1: 1, data2: 127, offData2: 0, description: 'GT-1000CORE Assign 1' },
      { label: 'Assign 2 (CC#2)', category: 'fx', type: 'CC', data1: 2, data2: 127, offData2: 0, description: 'GT-1000CORE Assign 2' },
      { label: 'Assign 3 (CC#3)', category: 'fx', type: 'CC', data1: 3, data2: 127, offData2: 0, description: 'GT-1000CORE Assign 3' },
      { label: 'Assign 4 (CC#4)', category: 'fx', type: 'CC', data1: 4, data2: 127, offData2: 0, description: 'GT-1000CORE Assign 4' },
      { label: 'Tap Tempo (CC#64)', category: 'utility', type: 'CC', data1: 64, data2: 127, offData2: 0, description: 'Assign to Tap Tempo' },
      { label: 'Tuner (CC#65)', category: 'utility', type: 'CC', data1: 65, data2: 127, offData2: 0, description: 'Assign to Tuner' },
      { label: 'Manual Mode (CC#80)', category: 'utility', type: 'CC', data1: 80, data2: 127, offData2: 0, description: 'Toggle Manual Mode' },
      {
        label: 'Custom SysEx (Roland)',
        category: 'utility',
        type: 'SYSEX',
        data1: 0,
        data2: 0,
        sysexHex: 'F0 41 10 00 00 00 4F 12 20 00 00 00 01 5F F7',
        description: 'Roland/BOSS GT-1000CORE SysEx テンプレート（アドレス・値を編集して使用）',
      },
    ],
  },

  'pocket-master': {
    id: 'pocket-master',
    name: 'Pocket Master',
    brand: 'Sonicake',
    defaultChannel: 1,
    supportedChannels: [1],
    channelNote: 'CH 1 固定（本体仕様）',
    description: '100 Presets (01A–25D, PC#0–99) & FX Module Toggle (CC#43–51)',
    patchCount: 100,
    ccLabels: {
      1: 'EXP / Volume',
      6: 'Patch Volume',
      7: 'Master Volume',
      22: 'Patch Down',
      23: 'Patch Up',
      24: 'Bank Down',
      25: 'Bank Up',
      43: 'NR (Noise Reduction)',
      44: 'FX1',
      45: 'DRV (Drive)',
      46: 'AMP',
      47: 'CAB / IR',
      48: 'EQ',
      49: 'FX2 (Mod)',
      50: 'DLY (Delay)',
      51: 'RVB (Reverb)',
    },
    formatPatchName: (idx: number) => {
      const bank = Math.floor(idx / 4) + 1;
      const slot = ['A', 'B', 'C', 'D'][idx % 4];
      return `${String(bank).padStart(2, '0')}${slot}`;
    },
    buildPatchAction: (idx: number, channel: number): MidiAction => {
      const bank = Math.floor(idx / 4) + 1;
      const slot = ['A', 'B', 'C', 'D'][idx % 4];
      return {
        id: uid('pm-pc'),
        type: 'PC',
        channel,
        data1: idx,
        data2: 0,
        label: `Preset ${String(bank).padStart(2, '0')}${slot}`,
      };
    },
    presets: [
      { label: 'Preset 01A', category: 'patch', type: 'PC', data1: 0, data2: 0 },
      { label: 'Preset 01B', category: 'patch', type: 'PC', data1: 1, data2: 0 },
      { label: 'Preset 01C', category: 'patch', type: 'PC', data1: 2, data2: 0 },
      { label: 'Preset 01D', category: 'patch', type: 'PC', data1: 3, data2: 0 },
      { label: 'NR Toggle (CC#43)', category: 'fx', type: 'CC', data1: 43, data2: 127, offData2: 0, description: 'Noise Reduction ON/OFF' },
      { label: 'FX1 Toggle (CC#44)', category: 'fx', type: 'CC', data1: 44, data2: 127, offData2: 0, description: 'FX1 Module ON/OFF' },
      { label: 'DRV Toggle (CC#45)', category: 'fx', type: 'CC', data1: 45, data2: 127, offData2: 0, description: 'Drive Module ON/OFF' },
      { label: 'AMP Toggle (CC#46)', category: 'fx', type: 'CC', data1: 46, data2: 127, offData2: 0, description: 'Amp Module ON/OFF' },
      { label: 'CAB/IR Toggle (CC#47)', category: 'fx', type: 'CC', data1: 47, data2: 127, offData2: 0, description: 'Cab/IR Module ON/OFF' },
      { label: 'EQ Toggle (CC#48)', category: 'fx', type: 'CC', data1: 48, data2: 127, offData2: 0, description: 'EQ Module ON/OFF' },
      { label: 'FX2 Toggle (CC#49)', category: 'fx', type: 'CC', data1: 49, data2: 127, offData2: 0, description: 'Modulation/FX2 ON/OFF' },
      { label: 'DLY Toggle (CC#50)', category: 'fx', type: 'CC', data1: 50, data2: 127, offData2: 0, description: 'Delay Module ON/OFF' },
      { label: 'RVB Toggle (CC#51)', category: 'fx', type: 'CC', data1: 51, data2: 127, offData2: 0, description: 'Reverb Module ON/OFF' },
    ],
  },

  'pocket-amp': {
    id: 'pocket-amp',
    name: 'Pocket Amp',
    brand: 'M-VAVE',
    defaultChannel: 1,
    supportedChannels: [1],
    channelNote: 'CH 1 固定（本体仕様）',
    description: '80 Presets (PC#0–79) & External MIDI Control (CC)',
    patchCount: 80,
    ccLabels: {
      1: 'Module 1 / Gate',
      2: 'Module 2 / Amp',
      3: 'Module 3 / Mod',
      4: 'Module 4 / Delay',
      5: 'Module 5 / Reverb',
      11: 'Tuner',
    },
    formatPatchName: (idx: number) => `P${String(idx + 1).padStart(2, '0')}`,
    buildPatchAction: (idx: number, channel: number): MidiAction => ({
      id: uid('pa-pc'),
      type: 'PC',
      channel,
      data1: idx,
      data2: 0,
      label: `Preset P${String(idx + 1).padStart(2, '0')}`,
    }),
    presets: [
      { label: 'Preset P01', category: 'patch', type: 'PC', data1: 0, data2: 0 },
      { label: 'Preset P02', category: 'patch', type: 'PC', data1: 1, data2: 0 },
      { label: 'Preset P03', category: 'patch', type: 'PC', data1: 2, data2: 0 },
      { label: 'Preset P04', category: 'patch', type: 'PC', data1: 3, data2: 0 },
      { label: 'Module 1 / Gate (CC#1)', category: 'fx', type: 'CC', data1: 1, data2: 127, offData2: 0, description: 'Custom CC (実機に合わせて調整可能)' },
      { label: 'Module 2 / Amp (CC#2)', category: 'fx', type: 'CC', data1: 2, data2: 127, offData2: 0, description: 'Custom CC (実機に合わせて調整可能)' },
      { label: 'Module 3 / Mod (CC#3)', category: 'fx', type: 'CC', data1: 3, data2: 127, offData2: 0, description: 'Custom CC (実機に合わせて調整可能)' },
      { label: 'Module 4 / Delay (CC#4)', category: 'fx', type: 'CC', data1: 4, data2: 127, offData2: 0, description: 'Custom CC (実機に合わせて調整可能)' },
      { label: 'Module 5 / Reverb (CC#5)', category: 'fx', type: 'CC', data1: 5, data2: 127, offData2: 0, description: 'Custom CC (実機に合わせて調整可能)' },
      { label: 'Tuner (CC#11)', category: 'utility', type: 'CC', data1: 11, data2: 127, offData2: 0, description: 'Tuner ON/OFF' },
    ],
  },
};
