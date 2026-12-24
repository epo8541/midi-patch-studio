import type { TransportType } from '../types/midi';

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

/**
 * Wrap a raw MIDI/SysEx message into BLE MIDI packets (MTU-safe chunking).
 * BLE MIDI header byte: 10xxxxxx (bit7=1, bit6=0, 6-bit high timestamp)
 * Timestamp byte:       1xxxxxxx (bit7=1, 7-bit low timestamp)
 */
export function encodeBleMidiSysEx(sysex: Uint8Array, mtuPayload = 20): Uint8Array[] {
  const now = Date.now() & 0x1fff;
  const header = 0x80 | ((now >> 7) & 0x3f);
  const ts = 0x80 | (now & 0x7f);

  const packets: Uint8Array[] = [];
  if (sysex.length + 3 <= mtuPayload && sysex[sysex.length - 1] === 0xf7) {
    // Single BLE packet: [header, ts, F0, ..., ts, F7]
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

  public async connectUsb(portId?: string): Promise<{ outputs: MidiPortInfo[]; selected?: MidiPortInfo }> {
    if (!navigator.requestMIDIAccess) {
      throw new Error('このブラウザは Web MIDI API に対応していません（Chrome / Edge を推奨します）。');
    }
    this.disconnect();
    this.mode = 'usb';
    this.midiAccess = await navigator.requestMIDIAccess({ sysex: true });

    const outputs: MidiPortInfo[] = [];
    this.midiAccess.outputs.forEach((out) => {
      outputs.push({ id: out.id, name: out.name ?? out.id, manufacturer: out.manufacturer ?? undefined });
    });

    if (outputs.length === 0) {
      throw new Error('USB MIDI デバイスが見つかりませんでした。ケーブル接続と電源を確認してください。');
    }

    const targetId = portId ?? outputs[0].id;
    const output = this.midiAccess.outputs.get(targetId) ?? Array.from(this.midiAccess.outputs.values())[0];
    this.usbOutput = output;

    // Try to match corresponding input port by name
    const matchingInput = Array.from(this.midiAccess.inputs.values()).find(
      (inp) => inp.name === output.name
    ) ?? Array.from(this.midiAccess.inputs.values())[0];

    if (matchingInput) {
      this.usbInput = matchingInput;
      this.usbInput.onmidimessage = (ev) => {
        if (ev.data && this.onMessageCb) {
          this.onMessageCb(new Uint8Array(ev.data));
        }
      };
    }

    return {
      outputs,
      selected: { id: output.id, name: output.name ?? output.id, manufacturer: output.manufacturer ?? undefined },
    };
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
