import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bluetooth,
  Cpu,
  Download,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Send,
  Sliders,
  Trash2,
  Upload,
  Usb,
} from 'lucide-react';
import type {
  BankConfig,
  ControllerId,
  EffectorId,
  EffectorPresetOption,
  FootswitchConfig,
  LogEntry,
  MidiAction,
  MidiMessageType,
  PatchProject,
  SwitchBehavior,
  TransportType,
} from './types/midi';
import { EFFECTOR_PROFILES } from './profiles/effectors';
import { bytesToHex, UnifiedMidiTransport } from './transport/midiTransport';
import type { MidiPortInfo } from './transport/midiTransport';
import { CHOCOLATE_DISCOVERY_SYSEX, compileChocolatePlusBank } from './drivers/chocolatePlus';
import { buildNexfootGetInfo, compileNexfootBank } from './drivers/nexfoot';
import { parseSysExHex } from './utils/sysex';

function makeDefaultBanks(effector: EffectorId, channel = 1): BankConfig[] {
  const profile = EFFECTOR_PROFILES[effector];
  const validCh = profile.supportedChannels.includes(channel) ? channel : profile.defaultChannel;
  return Array.from({ length: 4 }, (_, bankIdx) => ({
    index: bankIdx,
    name: `Bank ${bankIdx + 1}`,
    switches: Array.from({ length: 4 }, (_, swIdx) => {
      const patchIdx = bankIdx * 4 + swIdx;
      const action = profile.buildPatchAction(patchIdx, validCh);
      return {
        index: swIdx,
        name: profile.formatPatchName(patchIdx),
        behavior: 'single' as SwitchBehavior,
        shortPress: [action],
        longPress: [],
      };
    }),
  }));
}

function clampChannelForEffector(effector: EffectorId, channel: number): number {
  const profile = EFFECTOR_PROFILES[effector];
  return profile.supportedChannels.includes(channel) ? channel : profile.defaultChannel;
}

const MIDI_0_127 = Array.from({ length: 128 }, (_, i) => i);

export default function App() {
  const transportRef = useRef<UnifiedMidiTransport | null>(null);
  if (!transportRef.current) {
    transportRef.current = new UnifiedMidiTransport();
  }

  const [controller, setController] = useState<ControllerId>('chocolate-plus');
  const [effector, setEffector] = useState<EffectorId>('gt-1000core');
  const [transportType, setTransportType] = useState<TransportType>('demo');
  const [connectedName, setConnectedName] = useState<string>('Simulator (Demo Mode)');
  const [usbPorts, setUsbPorts] = useState<MidiPortInfo[]>([]);
  const [selectedUsbPortId, setSelectedUsbPortId] = useState<string>('');
  const [midiChannel, setMidiChannel] = useState<number>(1);

  const [banks, setBanks] = useState<BankConfig[]>(() => makeDefaultBanks('gt-1000core', 1));
  const [activeBankIdx, setActiveBankIdx] = useState<number>(0);
  const [activeSwitchIdx, setActiveSwitchIdx] = useState<number>(0);
  const [isWriting, setIsWriting] = useState<boolean>(false);
  const [logs, setLogs] = useState<LogEntry[]>([
    {
      id: 'init',
      timestamp: new Date().toLocaleTimeString(),
      direction: 'info',
      message: 'MIDI Patch Studio 起動完了。USB / Bluetooth で接続するか、デモモードで SysEx を確認できます。',
    },
  ]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const addLog = (direction: LogEntry['direction'], message: string, hex?: string) => {
    setLogs((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toLocaleTimeString(),
        direction,
        message,
        hex,
      },
      ...prev.slice(0, 49),
    ]);
  };

  useEffect(() => {
    const transport = transportRef.current!;
    transport.onPortsChange((outputs) => {
      setUsbPorts(outputs);
    });
  }, []);

  const activeProfile = EFFECTOR_PROFILES[effector];
  const isChannelLocked = activeProfile.supportedChannels.length <= 1;
  const activeBank = banks[activeBankIdx];
  const activeSwitch = activeBank.switches[activeSwitchIdx];

  const switchLabels = controller === 'chocolate-plus' ? ['A', 'B', 'C', 'D'] : ['FT1', 'FT2', 'FT3', 'FT4'];

  const sendProbe = async (targetController: ControllerId) => {
    const transport = transportRef.current!;
    const probe = targetController === 'chocolate-plus' ? CHOCOLATE_DISCOVERY_SYSEX : buildNexfootGetInfo();
    await transport.sendSysEx(probe);
    addLog(
      'tx',
      `${targetController === 'chocolate-plus' ? 'Chocolate Discovery' : 'NEXFOOT GET_INFO'} 送信`,
      bytesToHex(probe)
    );
  };

  const handleSelectEffector = (nextEffector: EffectorId) => {
    const profile = EFFECTOR_PROFILES[nextEffector];
    const nextChannel = clampChannelForEffector(nextEffector, midiChannel);
    setEffector(nextEffector);
    setMidiChannel(nextChannel);
    setBanks(makeDefaultBanks(nextEffector, nextChannel));
    setActiveBankIdx(0);
    setActiveSwitchIdx(0);
    addLog(
      'info',
      `エフェクターを ${profile.brand} ${profile.name} に変更しました（${profile.channelNote}）。`
    );
  };

  const handleChangeMidiChannel = (nextChannel: number) => {
    const clamped = clampChannelForEffector(effector, nextChannel);
    setMidiChannel(clamped);
    setBanks((prev) =>
      prev.map((b) => ({
        ...b,
        switches: b.switches.map((sw) => ({
          ...sw,
          shortPress: sw.shortPress.map((a) => ({ ...a, channel: clamped })),
          longPress: sw.longPress.map((a) => ({ ...a, channel: clamped })),
        })),
      }))
    );
    addLog('info', `送信 MIDI チャンネルを CH ${clamped} に変更し、全パッチへ反映しました。`);
  };

  const handleConnect = async (mode: TransportType) => {
    const transport = transportRef.current!;
    transport.onMessage((data) => {
      addLog('rx', `受信 (${data.length} bytes)`, bytesToHex(data));
    });

    try {
      if (mode === 'demo') {
        transport.useDemo();
        setTransportType('demo');
        setConnectedName('Simulator (Demo Mode)');
        addLog('info', 'デモモード（シミュレーター）に切り替えました。');
        return;
      }

      if (mode === 'usb') {
        const res = await transport.connectUsb(controller, selectedUsbPortId || undefined);
        setTransportType('usb');
        setUsbPorts(res.outputs);
        setSelectedUsbPortId(res.selected.id);
        setConnectedName(res.selected.name);
        addLog('info', `USB MIDI に接続しました: ${res.selected.name}（検出ポート数: ${res.outputs.length}）`);
        await sendProbe(controller);
        return;
      }

      if (mode === 'ble') {
        const name = await transport.connectBle();
        setTransportType('ble');
        setConnectedName(name);
        addLog('info', `Bluetooth MIDI (BLE) に接続しました: ${name}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog('error', `接続エラー: ${msg}`);
    }
  };

  const handleSelectUsbPort = async (portId: string) => {
    const transport = transportRef.current!;
    try {
      const selected = transport.selectUsbPort(portId);
      setTransportType('usb');
      setSelectedUsbPortId(selected.id);
      setConnectedName(selected.name);
      addLog('info', `USB MIDI ポートを切り替えました: ${selected.name}`);
      await sendProbe(controller);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog('error', `ポート切替エラー: ${msg}`);
    }
  };

  const handleRefreshUsbPorts = async () => {
    try {
      const transport = transportRef.current!;
      const res = await transport.connectUsb(controller, selectedUsbPortId || undefined);
      setUsbPorts(res.outputs);
      setSelectedUsbPortId(res.selected.id);
      setConnectedName(res.selected.name);
      addLog('info', `USB MIDI ポート一覧を更新しました（${res.outputs.length} 件検出）。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog('error', `ポート更新エラー: ${msg}`);
    }
  };

  const updateActiveSwitch = (updater: (sw: FootswitchConfig) => FootswitchConfig) => {
    setBanks((prev) =>
      prev.map((b, bi) =>
        bi !== activeBankIdx
          ? b
          : {
              ...b,
              switches: b.switches.map((s, si) => (si !== activeSwitchIdx ? s : updater(s))),
            }
      )
    );
  };

  const applyPresetToSwitch = (preset: EffectorPresetOption) => {
    const ch = clampChannelForEffector(effector, midiChannel);
    const onAction: MidiAction = {
      id: `act-${Date.now()}`,
      type: preset.type,
      channel: ch,
      data1: preset.data1,
      data2: preset.data2,
      sysexHex: preset.sysexHex,
      bankSelectMsb: preset.bankSelectMsb,
      bankSelectLsb: preset.bankSelectLsb,
      label: preset.label,
    };

    const isToggle =
      (preset.category === 'fx' && preset.offData2 !== undefined) ||
      preset.offSysexHex !== undefined;
    const offAction: MidiAction[] = isToggle
      ? [
          {
            id: `act-off-${Date.now()}`,
            type: preset.type,
            channel: ch,
            data1: preset.data1,
            data2: preset.offData2 ?? 0,
            sysexHex: preset.offSysexHex,
            label: `${preset.label} OFF`,
          },
        ]
      : [];

    updateActiveSwitch((sw) => ({
      ...sw,
      name: preset.label.split(' ')[0] + (preset.label.split(' ')[1] ? ` ${preset.label.split(' ')[1]}` : ''),
      behavior: isToggle ? 'toggle' : 'single',
      shortPress: [onAction],
      longPress: offAction,
    }));

    addLog('info', `${switchLabels[activeSwitchIdx]} に「${preset.label}」を割り当てました。`);
  };

  const handleTestSysEx = async (sysexHex?: string) => {
    const parsed = parseSysExHex(sysexHex);
    if (!parsed.valid) {
      addLog('error', `SysEx テスト送信エラー: ${parsed.error}`);
      return;
    }
    try {
      const transport = transportRef.current!;
      const frame = new Uint8Array(parsed.bytes);
      await transport.sendSysEx(frame);
      addLog('tx', `SysEx テスト送信 (${frame.length}B)`, bytesToHex(frame));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog('error', `SysEx 送信エラー: ${msg}`);
    }
  };

  const compiledPreview = useMemo(() => {
    return controller === 'chocolate-plus'
      ? compileChocolatePlusBank(activeBank)
      : compileNexfootBank(activeBank, 1);
  }, [controller, activeBank]);

  const handleWriteToDevice = async () => {
    const transport = transportRef.current!;
    setIsWriting(true);
    try {
      addLog('info', `書き込み開始: ${compiledPreview.description}`);
      for (let i = 0; i < compiledPreview.frames.length; i++) {
        const frame = compiledPreview.frames[i];
        await transport.sendSysEx(frame);
        addLog(
          'tx',
          `Frame ${i + 1}/${compiledPreview.frames.length} (${frame.length}B)`,
          bytesToHex(frame.slice(0, 24)) + (frame.length > 24 ? ' ...' : '')
        );
      }
      addLog('info', `書き込み完了！(${transportType.toUpperCase()} / ${connectedName})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog('error', `書き込みエラー: ${msg}`);
    } finally {
      setIsWriting(false);
    }
  };

  const handleExportJson = () => {
    const project: PatchProject = {
      version: 1,
      controller,
      effector,
      midiChannel,
      banks,
    };
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${controller}_${effector}_patches.json`;
    a.click();
    URL.revokeObjectURL(url);
    addLog('info', '設定を JSON ファイルとして保存しました。');
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as PatchProject;
        const targetEffector = parsed.effector ?? effector;
        const clampedCh = clampChannelForEffector(targetEffector, parsed.midiChannel ?? 1);
        if (parsed.controller) setController(parsed.controller);
        setEffector(targetEffector);
        setMidiChannel(clampedCh);
        if (Array.isArray(parsed.banks) && parsed.banks.length > 0) {
          setBanks(
            parsed.banks.map((b) => ({
              ...b,
              switches: b.switches.map((sw) => ({
                ...sw,
                shortPress: sw.shortPress.map((a) => ({
                  ...a,
                  channel: clampChannelForEffector(targetEffector, a.channel),
                })),
                longPress: sw.longPress.map((a) => ({
                  ...a,
                  channel: clampChannelForEffector(targetEffector, a.channel),
                })),
              })),
            }))
          );
        }
        addLog('info', `JSON 設定を読み込みました: ${file.name}`);
      } catch {
        addLog('error', 'JSON の読み込みに失敗しました。ファイル形式を確認してください。');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const addActionRow = (listKey: 'shortPress' | 'longPress') => {
    const newAction: MidiAction = {
      id: `act-${Date.now()}`,
      type: 'CC',
      channel: clampChannelForEffector(effector, midiChannel),
      data1: 1,
      data2: listKey === 'shortPress' ? 127 : 0,
    };
    updateActiveSwitch((sw) => ({
      ...sw,
      [listKey]: [...sw[listKey], newAction],
    }));
  };

  const updateActionRow = (listKey: 'shortPress' | 'longPress', id: string, patch: Partial<MidiAction>) => {
    const safePatch =
      patch.channel !== undefined
        ? { ...patch, channel: clampChannelForEffector(effector, patch.channel) }
        : patch;
    updateActiveSwitch((sw) => ({
      ...sw,
      [listKey]: sw[listKey].map((a) => (a.id === id ? { ...a, ...safePatch } : a)),
    }));
  };

  const removeActionRow = (listKey: 'shortPress' | 'longPress', id: string) => {
    updateActiveSwitch((sw) => ({
      ...sw,
      [listKey]: sw[listKey].filter((a) => a.id !== id),
    }));
  };

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Sliders size={18} />
          </div>
          <div>
            <h1>MIDI Patch Studio</h1>
            <span>Chocolate Plus &amp; NEXFOOT Controller Patcher</span>
          </div>
        </div>

        <div className="topbar-controls">
          {/* Controller selector */}
          <div className="segmented" title="書き込み先コントローラー">
            <button
              className={controller === 'chocolate-plus' ? 'active choco' : ''}
              onClick={() => setController('chocolate-plus')}
            >
              <Cpu size={14} /> Chocolate Plus
            </button>
            <button
              className={controller === 'nexfoot' ? 'active nexfoot' : ''}
              onClick={() => setController('nexfoot')}
            >
              <Cpu size={14} /> NEXFOOT (CFW)
            </button>
          </div>

          {/* Transport selector */}
          <div className="segmented" title="接続方式">
            <button
              className={transportType === 'usb' ? 'active' : ''}
              onClick={() => handleConnect('usb')}
            >
              <Usb size={14} /> USB MIDI
            </button>
            <button
              className={transportType === 'ble' ? 'active' : ''}
              onClick={() => handleConnect('ble')}
            >
              <Bluetooth size={14} /> Bluetooth
            </button>
            <button
              className={transportType === 'demo' ? 'active' : ''}
              onClick={() => handleConnect('demo')}
            >
              <Play size={14} /> Demo
            </button>
          </div>

          {/* USB MIDI Port Picker Dropdown */}
          {(transportType === 'usb' || usbPorts.length > 0) && (
            <div className="port-picker" title="USB MIDI 出力ポートを選択">
              <Usb size={13} style={{ color: '#38bdf8', flexShrink: 0 }} />
              <select
                aria-label="USB MIDI ポート選択"
                value={selectedUsbPortId}
                onChange={(e) => handleSelectUsbPort(e.target.value)}
              >
                {usbPorts.length === 0 ? (
                  <option value="">ポート未検出</option>
                ) : (
                  usbPorts.map((port) => (
                    <option key={port.id} value={port.id}>
                      {port.name}
                    </option>
                  ))
                )}
              </select>
              <button
                className="icon-btn"
                title="ポート一覧を再スキャン"
                onClick={handleRefreshUsbPorts}
              >
                <RefreshCw size={13} />
              </button>
            </div>
          )}

          <div className="status-pill">
            <span className="status-dot" />
            {connectedName}
          </div>

          <button className="btn" onClick={handleExportJson}>
            <Download size={14} /> 保存
          </button>
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            <Upload size={14} /> 読込
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            style={{ display: 'none' }}
            onChange={handleImportJson}
          />
        </div>
      </header>

      <div className="workspace">
        {/* Left Sidebar: Effectors & Quick Palette */}
        <aside className="sidebar">
          <div>
            <div className="section-title">対象エフェクター (3機種)</div>
            <div className="effector-list">
              {(Object.keys(EFFECTOR_PROFILES) as EffectorId[]).map((id) => {
                const p = EFFECTOR_PROFILES[id];
                return (
                  <button
                    key={id}
                    className={`effector-card ${effector === id ? 'active' : ''}`}
                    onClick={() => handleSelectEffector(id)}
                  >
                    <div className="brand-tag">{p.brand}</div>
                    <div className="model-name">{p.name}</div>
                    <div className="desc">{p.description}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="field">
            <label>
              送信 MIDI チャンネル ({isChannelLocked ? 'CH 1 固定' : 'CH 1–16'})
            </label>
            <select
              value={midiChannel}
              disabled={isChannelLocked}
              onChange={(e) => handleChangeMidiChannel(Number(e.target.value))}
            >
              {activeProfile.supportedChannels.map((ch) => (
                <option key={ch} value={ch}>
                  Channel {ch}
                </option>
              ))}
            </select>
            <div className={`channel-meta ${isChannelLocked ? 'locked' : ''}`}>
              {isChannelLocked && <Lock size={11} />}
              <span>{activeProfile.channelNote}</span>
            </div>
          </div>

          <div>
            <div className="section-title">
              クイック割り当て ({switchLabels[activeSwitchIdx]} へセット)
            </div>
            <div className="palette-list">
              {activeProfile.presets.map((preset, idx) => (
                <button
                  key={idx}
                  className="palette-item"
                  onClick={() => applyPresetToSwitch(preset)}
                  title={preset.description}
                >
                  <span>{preset.label}</span>
                  <span className={`badge ${preset.type.toLowerCase()}`}>
                    <span>
                      {preset.type === 'SYSEX' ? 'SysEx' : `${preset.type} #${preset.data1}`}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Main Stage */}
        <main className="stage">
          <div className="bank-bar">
            <div className="bank-tabs">
              {banks.map((b, idx) => (
                <button
                  key={b.index}
                  className={`bank-tab ${idx === activeBankIdx ? 'active' : ''}`}
                  onClick={() => setActiveBankIdx(idx)}
                >
                  {controller === 'chocolate-plus' ? `Group ${idx + 1}` : `Page ${idx + 1}`}
                </button>
              ))}
            </div>

            <button
              className="btn btn-write"
              disabled={isWriting}
              onClick={handleWriteToDevice}
            >
              <Send size={15} />
              <span>
                {isWriting
                  ? '書き込み中...'
                  : `${controller === 'chocolate-plus' ? 'Chocolate Plus' : 'NEXFOOT'} に書き込む`}
              </span>
            </button>
          </div>

          {/* Pedal Visual Mockup */}
          <section className="pedal-chassis">
            <div className="pedal-header">
              <div style={{ fontSize: 13, fontWeight: 700, color: '#94a3b8' }}>
                {controller === 'chocolate-plus'
                  ? 'M-VAVE CHOCOLATE PLUS — Advanced Custom Mode'
                  : 'LIVTRA NEXFOOT (CFW) — Pedal Mode / NanoBridge v01'}
              </div>
              <div className={`pedal-lcd ${controller === 'chocolate-plus' ? 'choco' : ''}`}>
                {activeProfile.brand} {activeProfile.name} |{' '}
                {controller === 'chocolate-plus' ? `GRP 0${activeBankIdx + 1}` : `PG 0${activeBankIdx + 1}`}
              </div>
            </div>

            <div className="switches-grid">
              {activeBank.switches.map((sw, idx) => {
                const isSelected = idx === activeSwitchIdx;
                const firstAct = sw.shortPress[0];
                const secondAct = sw.longPress[0];
                const formatSummary = (act: MidiAction) => {
                  if (act.type === 'SYSEX') {
                    const parsed = parseSysExHex(act.sysexHex);
                    return parsed.valid ? `SysEx (${parsed.bytes.length}B)` : 'SysEx (未設定)';
                  }
                  if (act.type === 'PC') {
                    const patchIdx = (act.bankSelectMsb ?? 0) * 128 + act.data1;
                    const patchName =
                      patchIdx >= 0 && patchIdx < activeProfile.patchCount
                        ? activeProfile.formatPatchName(patchIdx)
                        : null;
                    return patchName ? `${patchName} (PC#${act.data1})` : `PC #${act.data1}`;
                  }
                  return `CC #${act.data1} (${act.data2})`;
                };
                return (
                  <div
                    key={sw.index}
                    className={`footswitch-pad ${isSelected ? 'selected' : ''} ${
                      controller === 'chocolate-plus' ? 'choco' : ''
                    }`}
                    onClick={() => setActiveSwitchIdx(idx)}
                  >
                    <div className="stomp-cap">{switchLabels[idx]}</div>
                    <div className="switch-label">{sw.name || `Switch ${switchLabels[idx]}`}</div>
                    <div className="switch-summary">
                      {firstAct ? (
                        <div>
                          <div>
                            {sw.behavior !== 'single' ? (
                              <span style={{ color: '#38bdf8', fontWeight: 700, marginRight: 4 }}>A</span>
                            ) : null}
                            <span className={`badge ${firstAct.type.toLowerCase()}`}>
                              <span>{formatSummary(firstAct)}</span>
                            </span>
                          </div>
                          {sw.behavior !== 'single' && secondAct ? (
                            <div style={{ marginTop: 3 }}>
                              <span style={{ color: '#c084fc', fontWeight: 700, marginRight: 4 }}>B</span>
                              <span className={`badge ${secondAct.type.toLowerCase()}`}>
                                <span>{formatSummary(secondAct)}</span>
                              </span>
                            </div>
                          ) : null}
                          <div style={{ marginTop: 4 }}>
                            <span>
                              {firstAct.type === 'SYSEX' ? 'SysEx' : `CH ${midiChannel}`} ·{' '}
                              {sw.behavior === 'single'
                                ? '単押し'
                                : sw.behavior === 'toggle'
                                ? 'A/B交互'
                                : 'モーメンタリー'}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <span>未割り当て</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Selected Switch Detailed Editor */}
          <section className="editor-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontSize: 15 }}>
                <span>フットスイッチ {switchLabels[activeSwitchIdx]} の詳細設定</span>
              </h2>
              <span style={{ fontSize: 11, color: '#8b9bb4' }}>
                生成予定: {compiledPreview.frames.length} SysEx フレーム
              </span>
            </div>

            <div className="form-row">
              <div className="field">
                <label>表示ラベル (NEXFOOT 画面 / メモ用)</label>
                <input
                  type="text"
                  maxLength={12}
                  value={activeSwitch.name}
                  onChange={(e) =>
                    updateActiveSwitch((sw) => ({ ...sw, name: e.target.value }))
                  }
                />
              </div>

              <div className="field">
                <label>スイッチ動作モード</label>
                <select
                  value={activeSwitch.behavior}
                  onChange={(e) => {
                    const nextBehavior = e.target.value as SwitchBehavior;
                    updateActiveSwitch((sw) => {
                      const prevLong = sw.longPress ?? [];
                      const prevShort = sw.shortPress ?? [];
                      let nextLong = prevLong;
                      if (nextBehavior !== 'single' && prevLong.length === 0) {
                        const base = prevShort[0];
                        nextLong = [
                          {
                            id: `act-b-${Date.now()}`,
                            type: base ? base.type : 'CC',
                            channel: clampChannelForEffector(effector, midiChannel),
                            data1: base ? base.data1 : 1,
                            data2: base && base.type === 'CC' ? (base.data2 > 0 ? 0 : 127) : 0,
                            bankSelectMsb: base?.bankSelectMsb,
                            bankSelectLsb: base?.bankSelectLsb,
                            sysexHex: base?.type === 'SYSEX' ? base.sysexHex ?? 'F0 7E 7F 06 01 F7' : undefined,
                          },
                        ];
                      }
                      return {
                        ...sw,
                        behavior: nextBehavior,
                        longPress: nextLong,
                      };
                    });
                  }}
                >
                  <option value="single">Single（単押し / パッチ切替）</option>
                  <option value="toggle">Toggle（オルタネイト動作 / A・B 交互切替）</option>
                  <option value="momentary">Momentary（モーメンタリー / 押して A・離して B）</option>
                </select>
              </div>
            </div>

            <div className="ab-stack">
              {(
                [
                  {
                    key: 'shortPress' as const,
                    pill: activeSwitch.behavior !== 'single' ? 'A' : null,
                    blockClass: activeSwitch.behavior !== 'single' ? 'state-a' : '',
                    title:
                      activeSwitch.behavior === 'toggle'
                        ? '状態 A の MIDI メッセージ（1回目 / ON）'
                        : activeSwitch.behavior === 'momentary'
                        ? '状態 A の MIDI メッセージ（押した時 / ON）'
                        : 'MIDI メッセージ（単押し）',
                    actions: activeSwitch.shortPress ?? [],
                    show: true,
                  },
                  {
                    key: 'longPress' as const,
                    pill: 'B',
                    blockClass: 'state-b',
                    title:
                      activeSwitch.behavior === 'toggle'
                        ? '状態 B の MIDI メッセージ（2回目 / OFF）'
                        : '状態 B の MIDI メッセージ（離した時 / OFF）',
                    actions: activeSwitch.longPress ?? [],
                    show: activeSwitch.behavior !== 'single',
                  },
                ]
              )
                .filter((sec) => sec.show)
                .map((sec) => (
                  <div key={sec.key} className={`ab-block ${sec.blockClass}`}>
                    <div className="ab-block-header">
                      <span className="ab-block-title">
                        {sec.pill ? (
                          <span className={`state-pill ${sec.pill.toLowerCase()}`}>{sec.pill}</span>
                        ) : null}
                        <span>{sec.title}</span>
                      </span>
                      <button className="btn" onClick={() => addActionRow(sec.key)}>
                        <Plus size={12} /> <span>追加</span>
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {sec.actions.map((act) => {
                        const sysexCheck = act.type === 'SYSEX' ? parseSysExHex(act.sysexHex) : null;
                        const currentPatchIdx = Math.min(
                          activeProfile.patchCount - 1,
                          Math.max(0, (act.bankSelectMsb ?? 0) * 128 + act.data1)
                        );
                        return (
                          <div key={act.id} className="action-row">
                            <select
                              value={act.type}
                              onChange={(e) => {
                                const nextType = e.target.value as MidiMessageType;
                                if (nextType === 'PC') {
                                  const clampedPatch = Math.min(
                                    activeProfile.patchCount - 1,
                                    Math.max(0, act.data1)
                                  );
                                  const bank = Math.floor(clampedPatch / 128);
                                  updateActionRow(sec.key, act.id, {
                                    type: 'PC',
                                    channel: clampChannelForEffector(effector, midiChannel),
                                    data1: clampedPatch % 128,
                                    bankSelectMsb: bank > 0 ? bank : undefined,
                                    bankSelectLsb: bank > 0 ? 0 : undefined,
                                  });
                                } else if (nextType === 'CC') {
                                  updateActionRow(sec.key, act.id, {
                                    type: 'CC',
                                    channel: clampChannelForEffector(effector, midiChannel),
                                    data1: Math.min(127, Math.max(0, act.data1)),
                                    bankSelectMsb: undefined,
                                    bankSelectLsb: undefined,
                                  });
                                } else {
                                  updateActionRow(sec.key, act.id, {
                                    type: 'SYSEX',
                                    sysexHex: act.sysexHex || 'F0 7E 7F 06 01 F7',
                                  });
                                }
                              }}
                            >
                              <option value="PC">PC (Program Change)</option>
                              <option value="CC">CC (Control Change)</option>
                              <option value="SYSEX">SysEx (System Exclusive)</option>
                            </select>

                            {act.type === 'SYSEX' ? (
                              <>
                                <div className="sysex-field-wrap">
                                  <input
                                    type="text"
                                    className="sysex-input"
                                    placeholder="F0 41 10 00 00 00 4F 12 ... F7"
                                    value={act.sysexHex ?? ''}
                                    onChange={(e) =>
                                      updateActionRow(sec.key, act.id, { sysexHex: e.target.value })
                                    }
                                  />
                                  <span
                                    className={`sysex-status ${sysexCheck?.valid ? 'ok' : 'err'}`}
                                  >
                                    {sysexCheck?.valid
                                      ? `✓ 有効 (${sysexCheck.bytes.length} bytes)`
                                      : sysexCheck?.error}
                                  </span>
                                </div>
                                <button
                                  className="btn"
                                  disabled={!sysexCheck?.valid}
                                  title="接続中の機器にこの SysEx をテスト送信"
                                  onClick={() => handleTestSysEx(act.sysexHex)}
                                >
                                  <Send size={12} /> <span>テスト送信</span>
                                </button>
                              </>
                            ) : act.type === 'PC' ? (
                              <>
                                <label style={{ fontSize: 11, color: '#8b9bb4' }}>PC#</label>
                                <select
                                  value={currentPatchIdx}
                                  onChange={(e) => {
                                    const nextIdx = Number(e.target.value);
                                    const bank = Math.floor(nextIdx / 128);
                                    updateActionRow(sec.key, act.id, {
                                      channel: clampChannelForEffector(effector, midiChannel),
                                      data1: nextIdx % 128,
                                      bankSelectMsb: bank > 0 ? bank : undefined,
                                      bankSelectLsb: bank > 0 ? 0 : undefined,
                                    });
                                  }}
                                >
                                  {Array.from({ length: activeProfile.patchCount }, (_, idx) => {
                                    const bank = Math.floor(idx / 128);
                                    const pc = idx % 128;
                                    const patchName = activeProfile.formatPatchName(idx);
                                    const label =
                                      bank > 0
                                        ? `${patchName} (Bank ${bank} / PC #${pc})`
                                        : `${patchName} (PC #${pc})`;
                                    return (
                                      <option key={idx} value={idx}>
                                        {label}
                                      </option>
                                    );
                                  })}
                                </select>
                              </>
                            ) : (
                              <>
                                <label style={{ fontSize: 11, color: '#8b9bb4' }}>CC#</label>
                                <select
                                  value={Math.min(127, Math.max(0, act.data1))}
                                  onChange={(e) =>
                                    updateActionRow(sec.key, act.id, {
                                      channel: clampChannelForEffector(effector, midiChannel),
                                      data1: Number(e.target.value),
                                    })
                                  }
                                >
                                  {MIDI_0_127.map((cc) => {
                                    const ccName = activeProfile.ccLabels?.[cc];
                                    return (
                                      <option key={cc} value={cc}>
                                        {ccName ? `CC #${cc} — ${ccName}` : `CC #${cc}`}
                                      </option>
                                    );
                                  })}
                                </select>
                                <label style={{ fontSize: 11, color: '#8b9bb4' }}>Val</label>
                                <select
                                  value={Math.min(127, Math.max(0, act.data2))}
                                  onChange={(e) =>
                                    updateActionRow(sec.key, act.id, {
                                      channel: clampChannelForEffector(effector, midiChannel),
                                      data2: Number(e.target.value),
                                    })
                                  }
                                >
                                  {MIDI_0_127.map((val) => (
                                    <option key={val} value={val}>
                                      {val === 0
                                        ? '0 (OFF)'
                                        : val === 64
                                        ? '64 (MID)'
                                        : val === 127
                                        ? '127 (ON)'
                                        : String(val)}
                                    </option>
                                  ))}
                                </select>
                              </>
                            )}

                            <button
                              className="btn btn-danger"
                              style={{ marginLeft: 'auto', padding: '4px 8px' }}
                              onClick={() => removeActionRow(sec.key, act.id)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
            </div>
          </section>

          {/* SysEx & Communication Log */}
          <section className="log-panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ color: '#94a3b8', fontWeight: 700 }}>
                SYSEX / MIDI 通信ログ ({transportType.toUpperCase()})
              </span>
              <button
                className="btn"
                style={{ padding: '2px 8px', fontSize: 11 }}
                onClick={() => setLogs([])}
              >
                クリア
              </button>
            </div>
            <div className="log-entries">
              {logs.map((entry) => (
                <div key={entry.id} className={`log-line ${entry.direction}`}>
                  <span style={{ color: '#64748b' }}>[{entry.timestamp}]</span>
                  <span style={{ fontWeight: 700 }}>{entry.direction.toUpperCase()}</span>
                  <span>{entry.message}</span>
                  {entry.hex && <span style={{ color: '#94a3b8' }}>{entry.hex}</span>}
                </div>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
