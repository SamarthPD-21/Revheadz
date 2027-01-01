import { afterEach, describe, expect, it, vi } from "vitest";
import { hostRoom, joinRoom, type Message, type Room, type RoomEvents } from "../lib/drag/net";

/** In-memory brokers, and which of them each side can't reach. */
const net = vi.hoisted(() => ({ subs: new Map<string, ((t: string, p: string) => void)[]>(), blocked: { rh: "", rg: "" } as Record<string, string> }));

vi.mock("peerjs", () => ({ default: class { constructor() { throw new Error("no direct link"); } } }));
vi.mock("../lib/drag/mqtt", () => ({
  connectMqtt: async (url: string, clientId: string) => {
    const blocked = net.blocked[clientId.slice(0, 2)];
    if (blocked && url.includes(blocked)) throw new Error("timeout");
    let onMessage: (t: string, p: string) => void = () => {};
    let open = true;
    return {
      publish: (t: string, p: string) => { if (open) for (const fn of net.subs.get(url + t) ?? []) queueMicrotask(() => fn(t, p)); },
      subscribe: (t: string) => net.subs.set(url + t, [...(net.subs.get(url + t) ?? []), (topic, p) => { if (open) onMessage(topic, p); }]),
      onMessage: (fn: typeof onMessage) => { onMessage = fn; },
      onClose: () => {},
      close: () => { open = false; },
    };
  },
}));

function side() {
  const got: Message[] = [];
  const state: { room?: Room; error?: string } = {};
  const events: RoomEvents = { onOpen: (r) => { state.room = r; }, onMessage: (m) => got.push(m), onClose: () => {}, onError: (e) => { state.error = e; } };
  return { got, state, events };
}

describe("drag rooms: meeting through the relay", () => {
  afterEach(() => { net.subs.clear(); net.blocked = { rh: "", rg: "" }; vi.useRealTimers(); });

  it.each([["nothing", ""], ["the host", "rh"], ["the guest", "rg"]])("connects both players once each when %s can't reach one broker", async (_, who) => {
    for (const broker of ["emqx", "hivemq"]) {
      vi.useFakeTimers();
      net.subs.clear();
      net.blocked = { rh: "", rg: "", ...(who ? { [who]: broker } : {}) };
      const host = side(), guest = side();
      await hostRoom("ABCD", host.events);
      await joinRoom("ABCD", guest.events);
      await vi.advanceTimersByTimeAsync(3000);
      expect(guest.state.error).toBeUndefined();
      guest.state.room!.send({ type: "ready", ready: true });
      await vi.advanceTimersByTimeAsync(100);
      host.state.room!.send({ type: "ready", ready: true });
      await vi.advanceTimersByTimeAsync(100);
      expect(host.got).toEqual([{ type: "ready", ready: true }]);
      expect(guest.got).toEqual([{ type: "ready", ready: true }]);
      host.state.room!.close();
      guest.state.room!.close();
      await vi.advanceTimersByTimeAsync(500);
    }
  });
});
