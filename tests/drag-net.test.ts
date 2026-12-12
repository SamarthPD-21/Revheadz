import { describe, expect, it } from "vitest";
import { iceServers, normaliseCode } from "../lib/drag/net";
import { connectPacket, publishPacket, readPackets, readPublish, varLen } from "../lib/drag/mqtt";

describe("drag rooms: connecting", () => {
  it("uses working STUN servers, and none of the shut-down PeerJS relays", () => {
    const servers = iceServers({});
    const urls = servers.flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
    expect(urls.some((u) => u.startsWith("stun:"))).toBe(true);
    expect(urls.some((u) => u.includes("peerjs.com"))).toBe(false);
    expect(urls.some((u) => u.startsWith("turn"))).toBe(false);
  });

  it("adds a TURN relay when one is configured", () => {
    const servers = iceServers({
      NEXT_PUBLIC_TURN_URLS: "turn:relay.example.com:80, turns:relay.example.com:443?transport=tcp",
      NEXT_PUBLIC_TURN_USERNAME: "user",
      NEXT_PUBLIC_TURN_CREDENTIAL: "secret",
    });
    const relay = servers.find((s) => [s.urls].flat().some((u) => u.startsWith("turn")));
    expect(relay).toEqual({ urls: ["turn:relay.example.com:80", "turns:relay.example.com:443?transport=tcp"], username: "user", credential: "secret" });
  });

  it("reads room codes the way people type them", () => {
    expect(normaliseCode(" ab-c d ")).toBe("ABCD");
    expect(normaliseCode("wxyz9")).toBe("WXYZ");
    expect(normaliseCode("")).toBe("");
    expect(normaliseCode("1i0o")).toBe("1I0O");
  });
});

describe("drag rooms: the relay's MQTT packets", () => {
  it("encodes lengths the way the protocol does", () => {
    expect(varLen(0)).toEqual([0]);
    expect(varLen(127)).toEqual([127]);
    expect(varLen(128)).toEqual([0x80, 1]);
    expect(varLen(16383)).toEqual([0xff, 0x7f]);
  });

  it("reads back what it publishes, even split across socket frames", () => {
    const a = publishPacket("revheadz/drag/v2/ABCD/h", JSON.stringify({ sid: "x", m: { type: "ready", ready: true } }));
    const b = publishPacket("t", "é".repeat(100)); // multi-byte text and a two-byte length
    const both = new Uint8Array([...a, ...b]);
    const first = readPackets(both.slice(0, a.length + 3));
    expect(first.packets).toHaveLength(1);
    expect(readPublish(first.packets[0][1])).toEqual(["revheadz/drag/v2/ABCD/h", '{"sid":"x","m":{"type":"ready","ready":true}}']);
    const second = readPackets(new Uint8Array([...first.rest, ...both.slice(a.length + 3)]));
    expect(readPublish(second.packets[0][1])).toEqual(["t", "é".repeat(100)]);
    expect(second.rest).toHaveLength(0);
  });

  it("asks for a clean session with the will it was given", () => {
    const p = connectPacket("id", 10, { topic: "w", payload: "bye" });
    expect(p[0]).toBe(0x10);
    expect(p[9]).toBe(0x02 | 0x04); // connect flags: clean session + will
    expect(new TextDecoder().decode(p.slice(-3))).toBe("bye");
  });
});
