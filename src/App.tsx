import React, { useMemo, useRef, useState } from 'react';
import {
  Bluetooth,
  Cpu,
  Download,
  Play,
  Plus,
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
  PatchProject,
  SwitchBehavior,
  TransportType,
} from './types/midi';
import { EFFECTOR_PROFILES } from './profiles/effectors';
import { bytesToHex, UnifiedMidiTransport } from './transport/midiTransport';
import { CHOCOLATE_DISCOVERY_SYSEX, compileChocolatePlusBank } from './drivers/chocolatePlus';
import { buildNexfootGetInfo, compileNexfootBank } from './drivers/nexfoot';

function makeDefaultBanks(effector: EffectorId, channel = 1): BankConfig[] {
  const profile = EFFECTOR_PROFILES[effector];
  return Array.from({ length: 4 }, (_, bankIdx) => ({
    index: bankIdx,
    name: `Bank ${bankIdx + 1}`,
    switches: Array.from({ length: 4 }, (_, swIdx) => {
      const patchIdx = bankIdx * 4 + swIdx;
      const action = profile.buildPatchAction(patchIdx, channel);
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

export default function App() {
  const transportRef = useRef<UnifiedMidiTransport | null>(null);
  if (!transportRef.current) {
    transportRef.current = new UnifiedMidiTransport();
  }

  const [controller, setController] = useState<ControllerId>('chocolate-plus');
  const [effector, setEffector] = useState<EffectorId>('gt-1000core');
  const [transportType, setTransportType] = useState<TransportType>('demo');
  const [connectedName, setConnectedName] = useState<string>('Simulator (Demo Mode)');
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

  const activeProfile = EFFECTOR_PROFILES[effector];
  const activeBank = banks[activeBankIdx];
  const activeSwitch = activeBank.switches[activeSwitchIdx];

  const switchLabels = controller === 'chocolate-plus' ? ['A', 'B', 'C', 'D'] : ['FT1', 'FT2', 'FT3', 'FT4'];

  const handleSelectEffector = (nextEffector: EffectorId) => {
    setEffector(nextEffector);
    setBanks(makeDefaultBanks(nextEffector, midiChannel));
    setActiveBankIdx(0);
    setActiveSwitchIdx(0);
    addLog('info', `エフェクタープロファイルを ${EFFECTOR_PROFILES[nextEffector].brand} ${EFFECTOR_PROFILES[nextEffector].name} に切り替えました。`);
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
        const res = await transport.connectUsb();
        setTransportType('usb');
        setConnectedName(res.selected?.name ?? 'USB MIDI');
        addLog('info', `USB MIDI に接続しました: ${res.selected?.name}`);
        // Send discovery / info probe
        const probe = controller === 'chocolate-plus' ? CHOCOLATE_DISCOVERY_SYSEX : buildNexfootGetInfo();
        await transport.sendSysEx(probe);
        addLog('tx', `${controller === 'chocolate-plus' ? 'Chocolate Discovery' : 'NEXFOOT GET_INFO'} 送信`, bytesToHex(probe));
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
    const onAction: MidiAction = {
      id: `act-${Date.now()}`,
      type: preset.type,
      channel: midiChannel,
      data1: preset.data1,
      data2: preset.data2,
      bankSelectMsb: preset.bankSelectMsb,
      bankSelectLsb: preset.bankSelectLsb,
      label: preset.label,
    };

    const isToggle = preset.category === 'fx' && preset.offData2 !== undefined;
    const offAction: MidiAction[] = isToggle
      ? [
          {
            id: `act-off-${Date.now()}`,
            type: preset.type,
            channel: midiChannel,
            data1: preset.data1,
            data2: preset.offData2 ?? 0,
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
        addLog('tx', `Frame ${i + 1}/${compiledPreview.frames.length} (${frame.length}B)`, bytesToHex(frame.slice(0, 24)) + (frame.length > 24 ? ' ...' : ''));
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
        if (parsed.controller) setController(parsed.controller);
        if (parsed.effector) setEffector(parsed.effector);
        if (parsed.midiChannel) setMidiChannel(parsed.midiChannel);
        if (Array.isArray(parsed.banks) && parsed.banks.length > 0) setBanks(parsed.banks);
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
      channel: midiChannel,
      data1: 1,
      data2: listKey === 'shortPress' ? 127 : 0,
    };
    updateActiveSwitch((sw) => ({
      ...sw,
      [listKey]: [...sw[listKey], newAction],
    }));
  };

  const updateActionRow = (listKey: 'shortPress' | 'longPress', id: string, patch: Partial<MidiAction>) => {
    updateActiveSwitch((sw) => ({
      ...sw,
      [listKey]: sw[listKey].map((a) => (a.id === id ? { ...a, ...patch } : a)),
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
            <label>送信 MIDI チャンネル (CH 1–16)</label>
            <select
              value={midiChannel}
              onChange={(e) => setMidiChannel(Number(e.target.value))}
            >
              {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                <option key={ch} value={ch}>
                  Channel {ch}
                </option>
              ))}
            </select>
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
                    {preset.type} #{preset.data1}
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
              {isWriting
                ? '書き込み中...'
                : `${controller === 'chocolate-plus' ? 'Chocolate Plus' : 'NEXFOOT'} に書き込む`}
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
                        <>
                          <span className={`badge ${firstAct.type.toLowerCase()}`}>
                            {firstAct.type} #{firstAct.data1}
                            {firstAct.type === 'CC' ? ` (${firstAct.data2})` : ''}
                          </span>
                          <div style={{ marginTop: 4 }}>
                            CH {firstAct.channel} · {sw.behavior}
                          </div>
                        </>
                      ) : (
                        '未割り当て'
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
                フットスイッチ {switchLabels[activeSwitchIdx]} の詳細設定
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
                  onChange={(e) =>
                    updateActiveSwitch((sw) => ({
                      ...sw,
                      behavior: e.target.value as SwitchBehavior,
                    }))
                  }
                >
                  <option value="single">Single (単押し / パッチ切替)</option>
                  <option value="toggle">Toggle (踏むたびに ON / OFF 切替)</option>
                  <option value="momentary">Momentary (押している間だけ ON)</option>
                </select>
              </div>
            </div>

            {/* Short Press / ON Actions */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                <span className="section-title" style={{ marginBottom: 0 }}>
                  {activeSwitch.behavior === 'toggle' ? 'ON 時の MIDI メッセージ' : '短押し (Short Press) の MIDI メッセージ'}
                </span>
                <button className="btn" onClick={() => addActionRow('shortPress')}>
                  <Plus size={12} /> 追加
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {activeSwitch.shortPress.map((act) => (
                  <div key={act.id} className="action-row">
                    <select
                      value={act.type}
                      onChange={(e) =>
                        updateActionRow('shortPress', act.id, {
                          type: e.target.value as 'PC' | 'CC',
                        })
                      }
                    >
                      <option value="PC">PC (Program Change)</option>
                      <option value="CC">CC (Control Change)</option>
                    </select>
                    <label style={{ fontSize: 11, color: '#8b9bb4' }}>CH</label>
                    <input
                      type="number"
                      min={1}
                      max={16}
                      style={{ width: 56 }}
                      value={act.channel}
                      onChange={(e) =>
                        updateActionRow('shortPress', act.id, { channel: Number(e.target.value) })
                      }
                    />
                    <label style={{ fontSize: 11, color: '#8b9bb4' }}>
                      {act.type === 'PC' ? 'PC#' : 'CC#'}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={127}
                      style={{ width: 64 }}
                      value={act.data1}
                      onChange={(e) =>
                        updateActionRow('shortPress', act.id, { data1: Number(e.target.value) })
                      }
                    />
                    {act.type === 'CC' && (
                      <>
                        <label style={{ fontSize: 11, color: '#8b9bb4' }}>Val</label>
                        <input
                          type="number"
                          min={0}
                          max={127}
                          style={{ width: 64 }}
                          value={act.data2}
                          onChange={(e) =>
                            updateActionRow('shortPress', act.id, { data2: Number(e.target.value) })
                          }
                        />
                      </>
                    )}
                    <button
                      className="btn btn-danger"
                      style={{ marginLeft: 'auto', padding: '4px 8px' }}
                      onClick={() => removeActionRow('shortPress', act.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Long Press / OFF Actions */}
            {activeSwitch.behavior !== 'single' && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span className="section-title" style={{ marginBottom: 0 }}>
                    OFF / リリース時の MIDI メッセージ
                  </span>
                  <button className="btn" onClick={() => addActionRow('longPress')}>
                    <Plus size={12} /> 追加
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {activeSwitch.longPress.map((act) => (
                    <div key={act.id} className="action-row">
                      <select
                        value={act.type}
                        onChange={(e) =>
                          updateActionRow('longPress', act.id, {
                            type: e.target.value as 'PC' | 'CC',
                          })
                        }
                      >
                        <option value="CC">CC (Control Change)</option>
                        <option value="PC">PC (Program Change)</option>
                      </select>
                      <label style={{ fontSize: 11, color: '#8b9bb4' }}>CH</label>
                      <input
                        type="number"
                        min={1}
                        max={16}
                        style={{ width: 56 }}
                        value={act.channel}
                        onChange={(e) =>
                          updateActionRow('longPress', act.id, { channel: Number(e.target.value) })
                        }
                      />
                      <label style={{ fontSize: 11, color: '#8b9bb4' }}>
                        {act.type === 'PC' ? 'PC#' : 'CC#'}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={127}
                        style={{ width: 64 }}
                        value={act.data1}
                        onChange={(e) =>
                          updateActionRow('longPress', act.id, { data1: Number(e.target.value) })
                        }
                      />
                      {act.type === 'CC' && (
                        <>
                          <label style={{ fontSize: 11, color: '#8b9bb4' }}>Val</label>
                          <input
                            type="number"
                            min={0}
                            max={127}
                            style={{ width: 64 }}
                            value={act.data2}
                            onChange={(e) =>
                              updateActionRow('longPress', act.id, { data2: Number(e.target.value) })
                            }
                          />
                        </>
                      )}
                      <button
                        className="btn btn-danger"
                        style={{ marginLeft: 'auto', padding: '4px 8px' }}
                        onClick={() => removeActionRow('longPress', act.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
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
