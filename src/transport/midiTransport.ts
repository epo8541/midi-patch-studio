import type { ControllerId, TransportType } from '../types/midi';

export const BLE_MIDI_SERVICE_UUID = '03b80e5a-ede8-4b33-a751-6ce34ec4c700';
export const BLE_MIDI_CHAR_UUID = '7772e5db-3868-4112-a1a9-f2669d106bf3';

export interface MidiPortInfo {
  id: string;
  name: string;
  manufacturer?: string;
}

export function bytesToHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

function pickPreferredPort(outputs: MidiPortInfo[], controller?: ControllerId): MidiPortInfo {
  if (controller === 'nexfoot') {
    const nanoBridge = outputs.find((p) => /nanobridge/i.test(p.name));
    if (nanoBridge) return nanoBridge;
    const nexfoot = outputs.find((p) => /nexfoot|livtra/i.test(p.name));
    if (nexfoot) return nexfoot;
  } else if (controller === 'chocolate-plus') {
    const choco = outputs.find((p) => /sinco|footctrl|chocolate|m-?vave/i.test(p.name));
    if (choco) return choco;
  }
  return outputs[0];
}

/**
 * Wrap a raw MIDI/SysEx message into BLE MIDI packets (MTU-safe chunking).
 */
export function encodeBleMidiSysEx(sysex: Uint8Array, mtuPayload = 20): Uint8Array[] {
  const now = Date.now() & 0x1fff;
  const header = 0x80 | ((now >> 7) & 0x3f);
  const ts = 0x80 | (now & 0x7f);

  const packets: Uint8Array[] = [];
  if (sysex.length + 3 <= mtuPayload && sysex[sysex.length - 1] === 0xf7) {
    const pkt = new Uint8Array(sysex.length + 3);
    pkt[0] = header;
    pkt[1] = ts;
    pkt.set(sysex.subarray(0, sysex.length - 1), 2);
    pkt[sysex.length + 1] = ts;
    pkt[sysex.length + 2] = 0xf7;
    packets.push(pkt);
    return packets;
  }

  let offset = 0;
  let first = true;
  while (offset < sysex.length) {
    const isLastPossible = sysex.length - offset <= mtuPayload - 3;
    if (first) {
      const chunkLen = Math.min(mtuPayload - 2, sysex.length - offset);
      const pkt = new Uint8Array(chunkLen + 2);
      pkt[0] = header;
      pkt[1] = ts;
      pkt.set(sysex.subarray(offset, offset + chunkLen), 2);
      packets.push(pkt);
      offset += chunkLen;
      first = false;
    } else if (isLastPossible && sysex[sysex.length - 1] === 0xf7) {
      const bodyLen = sysex.length - 1 - offset;
      const pkt = new Uint8Array(bodyLen + 3);
      pkt[0] = header;
      if (bodyLen > 0) {
        pkt.set(sysex.subarray(offset, offset + bodyLen), 1);
      }
      pkt[bodyLen + 1] = ts;
      pkt[bodyLen + 2] = 0xf7;
      packets.push(pkt);
      offset = sysex.length;
    } else {
      const maxChunk = Math.min(mtuPayload - 1, sysex.length - 1 - offset);
      const pkt = new Uint8Array(maxChunk + 1);
      pkt[0] = header;
      pkt.set(sysex.subarray(offset, offset + maxChunk), 1);
      packets.push(pkt);
      offset += maxChunk;
    }
  }
  return packets;
}

export class UnifiedMidiTransport {
  private mode: TransportType = 'demo';
  private midiAccess: MIDIAccess | null = null;
  private usbOutput: MIDIOutput | null = null;
  private usbInput: MIDIInput | null = null;
  private bleDevice: BluetoothDevice | null = null;
  private bleChar: BluetoothRemoteGATTCharacteristic | null = null;
  private onMessageCb: ((data: Uint8Array) => void) | null = null;
  private onPortsChangeCb: ((outputs: MidiPortInfo[]) => void) | null = null;

  public getMode(): TransportType {
    return this.mode;
  }

  public isConnected(): boolean {
    if (this.mode === 'demo') return true;
    if (this.mode === 'usb') return this.usbOutput !== null;
    if (this.mode === 'ble') return this.bleChar !== null;
    return false;
  }

  public getDeviceName(): string {
    if (this.mode === 'demo') return 'Simulator (Demo Mode)';
    if (this.mode === 'usb') return this.usbOutput?.name ?? 'USB MIDI 未接続';
    if (this.mode === 'ble') return this.bleDevice?.name ?? 'BLE MIDI 未接続';
    return '未接続';
  }

  public onMessage(cb: (data: Uint8Array) => void): void {
    this.onMessageCb = cb;
  }

  public onPortsChange(cb: (outputs: MidiPortInfo[]) => void): void {
    this.onPortsChangeCb = cb;
  }

  public getUsbOutputs(): MidiPortInfo[] {
    if (!this.midiAccess) return [];
    const outputs: MidiPortInfo[] = [];
    this.midiAccess.outputs.forEach((out) => {
      outputs.push({
        id: out.id,
        name: out.name ?? out.id,
        manufacturer: out.manufacturer ?? undefined,
      });
    });
    return outputs;
  }

  private bindUsbPort(output: MIDIOutput): MidiPortInfo {
    if (this.usbInput) {
      this.usbInput.onmidimessage = null;
      this.usbInput = null;
    }

    this.usbOutput = output;

    if (this.midiAccess) {
      const inputs = Array.from(this.midiAccess.inputs.values());
      const matchingInput =
        inputs.find((inp) => inp.name === output.name) ??
        inputs.find((inp) => output.name && inp.name && inp.name.includes(output.name)) ??
        inputs[0];

      if (matchingInput) {
        this.usbInput = matchingInput;
        this.usbInput.onmidimessage = (ev) => {
          if (ev.data && this.onMessageCb) {
            this.onMessageCb(new Uint8Array(ev.data));
          }
        };
      }
    }

    return {
      id: output.id,
      name: output.name ?? output.id,
      manufacturer: output.manufacturer ?? undefined,
    };
  }

  public async connectUsb(
    preferredController?: ControllerId,
    portId?: string
  ): Promise<{ outputs: MidiPortInfo[]; selected: MidiPortInfo }> {
    if (!navigator.requestMIDIAccess) {
      throw new Error('このブラウザは Web MIDI API に対応していません（Chrome / Edge を推奨します）。');
    }

    // Disconnect BLE if active
    if (this.bleDevice?.gatt?.connected) {
      this.bleDevice.gatt.disconnect();
    }
    this.bleDevice = null;
    this.bleChar = null;

    if (!this.midiAccess) {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: true });
      this.midiAccess.onstatechange = () => {
        if (this.onPortsChangeCb) {
          this.onPortsChangeCb(this.getUsbOutputs());
        }
      };
    }

    this.mode = 'usb';
    const outputs = this.getUsbOutputs();
    if (outputs.length === 0) {
      throw new Error('USB MIDI デバイスが見つかりませんでした。ケーブル接続と電源を確認してください。');
    }

    const chosenInfo =
      (portId ? outputs.find((o) => o.id === portId) : undefined) ??
      pickPreferredPort(outputs, preferredController);

    const output =
      this.midiAccess.outputs.get(chosenInfo.id) ?? Array.from(this.midiAccess.outputs.values())[0];

    const selected = this.bindUsbPort(output);
    return { outputs, selected };
  }

  public selectUsbPort(portId: string): MidiPortInfo {
    if (!this.midiAccess) {
      throw new Error('USB MIDI が初期化されていません。先に「USB MIDI」をクリックしてください。');
    }
    const output = this.midiAccess.outputs.get(portId);
    if (!output) {
      throw new Error('選択された USB MIDI ポートが見つかりませんでした。');
    }
    this.mode = 'usb';
    return this.bindUsbPort(output);
  }

  public async connectBle(): Promise<string> {
    if (!navigator.bluetooth) {
      throw new Error('このブラウザは Web Bluetooth API に対応していません（Chrome / Edge を推奨します）。');
    }
    this.disconnect();
    this.mode = 'ble';

    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [BLE_MIDI_SERVICE_UUID] }],
    });

    const server = await device.gatt?.connect();
    if (!server) {
      throw new Error('BLE GATT サーバーへの接続に失敗しました。');
    }
    const service = await server.getPrimaryService(BLE_MIDI_SERVICE_UUID);
    const char = await service.getCharacteristic(BLE_MIDI_CHAR_UUID);

    await char.startNotifications();
    char.addEventListener('characteristicvaluechanged', (ev: Event) => {
      const target = ev.target as BluetoothRemoteGATTCharacteristic;
      if (target.value && this.onMessageCb) {
        const raw = new Uint8Array(target.value.buffer);
        this.onMessageCb(raw);
      }
    });

    this.bleDevice = device;
    this.bleChar = char;
    return device.name ?? 'BLE MIDI Device';
  }

  public useDemo(): void {
    this.disconnect();
    this.mode = 'demo';
  }

  public disconnect(): void {
    if (this.usbInput) {
      this.usbInput.onmidimessage = null;
      this.usbInput = null;
    }
    this.usbOutput = null;
    if (this.bleDevice?.gatt?.connected) {
      this.bleDevice.gatt.disconnect();
    }
    this.bleDevice = null;
    this.bleChar = null;
  }

  public async sendSysEx(sysex: Uint8Array): Promise<void> {
    if (this.mode === 'demo') {
      await new Promise((r) => setTimeout(r, 30));
      return;
    }
    if (this.mode === 'usb') {
      if (!this.usbOutput) throw new Error('USB MIDI 出力ポートが未接続です。');
      this.usbOutput.send(sysex);
      return;
    }
    if (this.mode === 'ble') {
      if (!this.bleChar) throw new Error('BLE MIDI が未接続です。');
      const packets = encodeBleMidiSysEx(sysex);
      for (const pkt of packets) {
        await this.bleChar.writeValueWithoutResponse(pkt as unknown as BufferSource);
        await new Promise((r) => setTimeout(r, 12));
      }
    }
  }
}
