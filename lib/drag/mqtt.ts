/**
 * Just enough MQTT 3.1.1 over a WebSocket to pass small JSON messages through a public broker:
 * connect (with a last will), subscribe, publish at QoS 0 and keep alive. Drag rooms use it as
 * a relay when two browsers can't reach each other directly.
 */

export interface MqttWill {
  topic: string;
  payload: string;
}

export interface MqttClient {
  publish: (topic: string, payload: string) => void;
  subscribe: (topic: string) => void;
  onMessage: (fn: (topic: string, payload: string) => void) => void;
  onClose: (fn: () => void) => void;
  close: () => void;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** MQTT's variable-length "remaining length". */
export function varLen(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

const str = (s: string) => {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 0xff, ...b];
};

const packet = (type: number, body: number[]) => new Uint8Array([type, ...varLen(body.length), ...body]);

export function connectPacket(clientId: string, keepAliveS: number, will?: MqttWill): Uint8Array {
  // clean session, plus a QoS 0 will when given
  const flags = 0x02 | (will ? 0x04 : 0);
  const body = [...str("MQTT"), 4, flags, keepAliveS >> 8, keepAliveS & 0xff, ...str(clientId)];
  if (will) body.push(...str(will.topic), ...str(will.payload));
  return packet(0x10, body);
}

export const publishPacket = (topic: string, payload: string) => packet(0x30, [...str(topic), ...enc.encode(payload)]);
export const subscribePacket = (id: number, topic: string) => packet(0x82, [id >> 8, id & 0xff, ...str(topic), 0]);

/** Splits a byte stream into whole packets: [type byte, body][], plus the unread tail. */
export function readPackets(buf: Uint8Array): { packets: [number, Uint8Array][]; rest: Uint8Array } {
  const packets: [number, Uint8Array][] = [];
  let i = 0;
  while (i < buf.length) {
    let len = 0;
    let mul = 1;
    let j = i + 1;
    for (;;) {
      if (j >= buf.length) return { packets, rest: buf.slice(i) };
      const b = buf[j++];
      len += (b & 0x7f) * mul;
      mul *= 128;
      if (!(b & 0x80)) break;
    }
    if (j + len > buf.length) return { packets, rest: buf.slice(i) };
    packets.push([buf[i], buf.slice(j, j + len)]);
    i = j + len;
  }
  return { packets, rest: new Uint8Array(0) };
}

/** Topic and text of a QoS 0 PUBLISH body. */
export function readPublish(body: Uint8Array): [string, string] {
  const n = (body[0] << 8) | body[1];
  return [dec.decode(body.slice(2, 2 + n)), dec.decode(body.slice(2 + n))];
}

/** Opens a connection; resolves once the broker accepts it. */
export function connectMqtt(url: string, clientId: string, will: MqttWill | undefined, timeoutMs: number): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, "mqtt");
    ws.binaryType = "arraybuffer";
    const KEEP_ALIVE_S = 10;
    let pending: Uint8Array = new Uint8Array(0);
    let message: (topic: string, payload: string) => void = () => {};
    let closed: () => void = () => {};
    let ping: ReturnType<typeof setInterval> | undefined;
    let subId = 1;
    let done = false;
    const fail = (e: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.close();
      reject(e);
    };
    const timer = setTimeout(() => fail(new Error("timeout")), timeoutMs);
    const client: MqttClient = {
      publish: (t, p) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(publishPacket(t, p));
      },
      subscribe: (t) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(subscribePacket(subId++, t));
      },
      onMessage: (fn) => (message = fn),
      onClose: (fn) => (closed = fn),
      close: () => {
        clearInterval(ping);
        if (ws.readyState === WebSocket.OPEN) ws.send(new Uint8Array([0xe0, 0])); // DISCONNECT, so the will isn't sent
        ws.close();
      },
    };
    ws.onopen = () => ws.send(connectPacket(clientId, KEEP_ALIVE_S, will));
    ws.onerror = () => fail(new Error("socket"));
    ws.onclose = () => {
      clearInterval(ping);
      if (done) closed();
      else fail(new Error("closed"));
    };
    ws.onmessage = (e) => {
      const data = new Uint8Array(e.data as ArrayBuffer);
      const joined = new Uint8Array(pending.length + data.length);
      joined.set(pending);
      joined.set(data, pending.length);
      const { packets, rest } = readPackets(joined);
      pending = rest;
      for (const [type, body] of packets) {
        const kind = type >> 4;
        if (kind === 2) {
          // CONNACK: return code 0 is accepted
          if (body[1] !== 0) return fail(new Error(`refused ${body[1]}`));
          done = true;
          clearTimeout(timer);
          ping = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send(new Uint8Array([0xc0, 0]));
          }, (KEEP_ALIVE_S * 1000) / 2);
          resolve(client);
        } else if (kind === 3) message(...readPublish(body));
      }
    };
  });
}
