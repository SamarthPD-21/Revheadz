"use client";

import type { Peer as PeerT } from "peerjs";
import type { DriveKey, DriveLog } from "./race";

/**
 * Two-player rooms over WebRTC (PeerJS). The host's peer id is derived from the room code,
 * so the guest only needs the code. Signalling goes through the public PeerJS broker (or your
 * own, see below); once connected, all traffic is browser to browser.
 *
 * Getting two browsers to talk takes ICE servers. STUN (Google's and Cloudflare's, free and
 * always up) finds each player's public address, which is enough on most home networks. When
 * both sit behind strict routers (mobile data, offices, some ISPs) the traffic has to go via a
 * TURN relay. PeerJS's own free relays have been shut down and no free TURN works without an
 * account, so when the direct link doesn't open, messages go through a public MQTT broker
 * instead (see BROKERS). A TURN relay of your own (Metered and Cloudflare have free tiers) keeps
 * more races direct:
 *
 *   NEXT_PUBLIC_TURN_URLS        comma-separated, e.g. turn:global.relay.metered.ca:80,turns:global.relay.metered.ca:443?transport=tcp
 *   NEXT_PUBLIC_TURN_USERNAME
 *   NEXT_PUBLIC_TURN_CREDENTIAL
 *
 * and, to run your own PeerJS broker instead of the public one, NEXT_PUBLIC_PEER_HOST (plus
 * NEXT_PUBLIC_PEER_PORT and NEXT_PUBLIC_PEER_PATH if they aren't 443 and "/").
 *
 * Fairness doesn't depend on the network: each player's reaction is measured against their
 * own tree on their own clock, and results are recomputed by replaying both drive logs. The
 * clock sync below only lines up the two trees so the race looks simultaneous.
 */

const ID_PREFIX = "revheadz-drag-v2-";
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L

export interface Player {
  name: string;
  carId: string;
  /** Simple controls (gas held for them). */
  assist: boolean;
}

export type Message =
  | { type: "hello"; player: Player }
  | { type: "ready"; ready: boolean }
  /** The sender moved to this class: races are within a class, so the other player follows. */
  | { type: "class"; classId: string }
  | { type: "ping"; t0: number }
  | { type: "pong"; t0: number; t1: number }
  /** Host -> guest: the tree starts at `atHost` on the host's clock. */
  | { type: "start"; race: number; atHost: number }
  /** A live input, ms since the sender's own green (the opponent's car is replayed from these). */
  | { type: "input"; race: number; ms: number; key: DriveKey }
  /** The sender's complete drive, once they've finished (or given up). */
  | { type: "log"; race: number; log: DriveLog }
  | { type: "leave" };

export function randomCode(): string {
  let c = "";
  for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return c;
}

export const normaliseCode = (raw: string) =>
  raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4);

export interface Room {
  code: string;
  isHost: boolean;
  send: (m: Message) => void;
  /** Host clock minus local clock, ms (0 on the host). */
  offset: () => number;
  close: () => void;
}

export interface RoomEvents {
  onOpen: (room: Room) => void;
  onMessage: (m: Message) => void;
  onClose: (reason: string) => void;
  onError: (message: string) => void;
}

/** How long to wait for the other browser before saying it isn't going to work, ms. */
const CONNECT_TIMEOUT_MS = 22000;
/** How long a direct connection gets before the guest also knocks through the relay, ms. */
const RELAY_AFTER_MS = 4000;

/**
 * Public MQTT brokers, used as a relay when the browsers can't reach each other directly (no
 * TURN set up, or strict networks on both sides). Each room talks on its own topics, and a race
 * is a few small messages.
 */
const BROKERS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt"];
const TOPIC = "revheadz/drag/v2/";

/** STUN that's always up, and a TURN relay if one is configured. */
export function iceServers(env: Record<string, string | undefined> = PUBLIC_ENV): RTCIceServer[] {
  const servers: RTCIceServer[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }, { urls: "stun:stun.cloudflare.com:3478" }];
  const turn = (env.NEXT_PUBLIC_TURN_URLS ?? "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  if (turn.length) servers.push({ urls: turn, username: env.NEXT_PUBLIC_TURN_USERNAME, credential: env.NEXT_PUBLIC_TURN_CREDENTIAL });
  return servers;
}

// (spelled out so the bundler inlines them in a static build)
const PUBLIC_ENV = {
  NEXT_PUBLIC_TURN_URLS: process.env.NEXT_PUBLIC_TURN_URLS,
  NEXT_PUBLIC_TURN_USERNAME: process.env.NEXT_PUBLIC_TURN_USERNAME,
  NEXT_PUBLIC_TURN_CREDENTIAL: process.env.NEXT_PUBLIC_TURN_CREDENTIAL,
  NEXT_PUBLIC_PEER_HOST: process.env.NEXT_PUBLIC_PEER_HOST,
  NEXT_PUBLIC_PEER_PORT: process.env.NEXT_PUBLIC_PEER_PORT,
  NEXT_PUBLIC_PEER_PATH: process.env.NEXT_PUBLIC_PEER_PATH,
};

/** Whether a relay is set up (without one, players on strict networks can't always connect). */
export const hasRelay = () => iceServers().length > 2;

async function makePeer(id?: string): Promise<PeerT> {
  const { default: Peer } = await import("peerjs"); // browser-only: load on demand
  const host = PUBLIC_ENV.NEXT_PUBLIC_PEER_HOST;
  const options = {
    debug: 0,
    config: { iceServers: iceServers() },
    ...(host ? { host, port: Number(PUBLIC_ENV.NEXT_PUBLIC_PEER_PORT || 443), path: PUBLIC_ENV.NEXT_PUBLIC_PEER_PATH || "/", secure: true } : {}),
  };
  return id ? new Peer(id, options) : new Peer(options);
}

const CANT_REACH = "Couldn't connect to the other player. Check that you're both online and try again.";
const NO_ROOM = "No room with that code. Check the code and that your friend's room is still open.";

function friendly(err: unknown): string {
  const type = (err as { type?: string })?.type;
  if (type === "unavailable-id") return "That room code is taken. Try creating again.";
  if (type === "peer-unavailable") return NO_ROOM;
  if (type === "network" || type === "server-error" || type === "socket-error") return "Couldn't reach the matchmaking server. Check your connection.";
  if (type === "browser-incompatible") return "This browser doesn't support peer-to-peer connections.";
  return (err as Error)?.message || "Connection failed.";
}

/** One way of getting messages to the other browser: a direct WebRTC channel, or the relay. */
interface Link {
  send: (m: Message) => void;
  /** Closes this link quietly. */
  drop: () => void;
}

/**
 * The room both players see once a link is chosen: clock sync, leave and loss. `release` frees
 * the network underneath (the PeerJS peer and the relay connection).
 */
function openRoom(code: string, isHost: boolean, link: Link, ev: RoomEvents, release: () => void) {
  let offset = 0;
  let bestRtt = Infinity;
  let closed = false;
  const room: Room = {
    code,
    isHost,
    send: (m) => {
      if (!closed) link.send(m);
    },
    offset: () => offset,
    close: () => {
      if (closed) return;
      link.send({ type: "leave" });
      closed = true;
      setTimeout(() => {
        link.drop();
        release();
      }, 150);
    },
  };
  ev.onOpen(room);
  // guest: estimate the host clock from the round trips with the smallest delay
  if (!isHost) {
    let n = 0;
    const ping = () => {
      if (closed || n++ >= 8) return;
      link.send({ type: "ping", t0: performance.now() });
      setTimeout(ping, 120);
    };
    ping();
  }
  return {
    receive: (m: Message) => {
      if (closed) return;
      if (m.type === "ping") link.send({ type: "pong", t0: m.t0, t1: performance.now() });
      else if (m.type === "pong") {
        const rtt = performance.now() - m.t0;
        if (rtt < bestRtt) {
          bestRtt = rtt;
          offset = m.t1 - (m.t0 + rtt / 2);
        }
      } else if (m.type === "leave") {
        closed = true;
        release();
        ev.onClose("Your opponent left.");
      } else ev.onMessage(m);
    },
    lost: () => {
      if (closed) return;
      closed = true;
      release();
      ev.onClose("Connection lost.");
    },
  };
}

type Session = ReturnType<typeof openRoom>;
type Relay = Awaited<ReturnType<typeof import("./mqtt").connectMqtt>>;

/** Relay envelope: `sid` is the guest the message is for or from ("*": any guest). */
interface Envelope {
  sid: string;
  knock?: true;
  welcome?: true;
  full?: true;
  m?: Message;
}

const parse = (payload: string): Envelope | null => {
  try {
    const e = JSON.parse(payload) as Envelope;
    return typeof e?.sid === "string" ? e : null;
  } catch {
    return null;
  }
};

/**
 * Connects to every broker at once and hands each one over as it answers. The two players can't
 * know which of them the other reaches, so both use all they can until they have met on one.
 */
async function relays(clientId: string, will: { topic: string; payload: string }, each: (client: Relay) => void) {
  const { connectMqtt } = await import("./mqtt");
  const up: Relay[] = [];
  await Promise.all(
    BROKERS.map(async (url) => {
      try {
        const client = await connectMqtt(url, clientId, will, 8000);
        up.push(client);
        each(client);
      } catch {
        /* the others may still answer */
      }
    }),
  );
  return up;
}

const newId = () => Math.random().toString(36).slice(2, 10);

/**
 * Opens a room and waits for one guest, both directly (PeerJS) and through the relay. The guest
 * picks the link: the first one its messages arrive on is the room's. Returns a cancel function.
 */
export async function hostRoom(code: string, ev: RoomEvents): Promise<() => void> {
  const toHost = `${TOPIC}${code}/h`;
  const toGuest = `${TOPIC}${code}/g`;
  let session: Session | null = null;
  let chosen: unknown = null;
  let cancelled = false;
  const clients: Relay[] = [];
  let peer: PeerT | null = null;
  const release = () => {
    cancelled = true;
    peer?.destroy();
    clients.forEach((c) => c.close());
  };

  // the first message from the guest on a link makes it the room's
  const bind = (key: unknown, link: Link) => (m: Message) => {
    if (chosen === null) {
      chosen = key;
      session = openRoom(code, true, link, ev, release);
    }
    if (chosen === key) session?.receive(m);
    else link.drop();
  };

  // each guest's link through the relay, and the broker it has settled on
  const guests = new Map<string, (m: Message) => void>();
  const through = new Map<string, Relay>();
  const serve = (client: Relay) => {
    if (cancelled) return client.close();
    clients.push(client);
    const sendTo = (via: Relay, sid: string, e: Omit<Envelope, "sid">) => via.publish(toGuest, JSON.stringify({ sid, ...e }));
    client.subscribe(toHost);
    client.onMessage((_, payload) => {
      const e = parse(payload);
      if (!e) return;
      const sid = e.sid;
      if (e.knock) {
        if (chosen !== null && chosen !== `relay:${sid}`) return sendTo(client, sid, { full: true });
        sendTo(client, sid, { welcome: true });
        if (!guests.has(sid)) guests.set(sid, bind(`relay:${sid}`, { send: (m) => sendTo(through.get(sid)!, sid, { m }), drop: () => {} }));
      } else if (e.m) {
        // a goodbye from a broker the guest passed over says nothing about the guest
        if ((through.get(sid) ?? client) !== client) return;
        if (e.m.type !== "leave") through.set(sid, client);
        guests.get(sid)?.(e.m);
      }
    });
    client.onClose(() => {
      if (typeof chosen === "string" && through.get(chosen.slice("relay:".length)) === client) session?.lost();
    });
  };

  // listen directly straight away (a guest can arrive before the relay is up), then add the relay
  const will = { topic: toGuest, payload: JSON.stringify({ sid: "*", m: { type: "leave" } }) };
  const relayUp = relays(`rh-${code}-${newId()}`, will, serve);
  let relayDone = false;
  let directError: string | null = null;
  try {
    peer = await makePeer(ID_PREFIX + code);
  } catch {
    peer = null;
  }
  peer?.on("connection", (conn) => {
    if (chosen !== null) {
      conn.on("open", () => conn.close()); // room is full
      return;
    }
    const onData = bind(conn, { send: (m) => conn.open && conn.send(m), drop: () => conn.close() });
    conn.on("data", (raw) => onData(raw as Message));
    conn.on("close", () => chosen === conn && session?.lost());
  });
  peer?.on("error", (e) => {
    // the room still works through the relay, unless the code itself is taken
    if ((e as { type?: string }).type === "unavailable-id" || (!clients.length && relayDone)) ev.onError(friendly(e));
    else directError = friendly(e);
  });
  await relayUp;
  relayDone = true;
  if (cancelled) {
    release();
    return release;
  }
  if (!clients.length && (!peer || directError)) {
    release();
    ev.onError(directError ?? "Couldn't reach the matchmaking server. Check your connection.");
  }
  return release;
}

/**
 * Joins a host's room by code: directly first, then also through the relay if that hasn't
 * connected after a few seconds. Whichever opens first is used. Returns a cancel function.
 */
export async function joinRoom(code: string, ev: RoomEvents): Promise<() => void> {
  const toHost = `${TOPIC}${code}/h`;
  const toGuest = `${TOPIC}${code}/g`;
  const sid = newId();
  let session: Session | null = null;
  let finished = false;
  let peer: PeerT | null = null;
  const clients: Relay[] = [];
  // what the direct attempt learned when it failed ("" when it failed without a reason)
  let directError: string | null = null;
  let relayTried = false;
  let relayDone = false;
  const timers: ReturnType<typeof setTimeout>[] = [];

  const release = () => {
    finished = true;
    timers.forEach(clearTimeout);
    peer?.destroy();
    clients.forEach((c) => c.close());
  };
  const giveUp = (msg: string) => {
    if (finished || session) return;
    release();
    ev.onError(msg);
  };
  const maybeGiveUp = () => {
    if (directError !== null && relayDone) giveUp(directError || CANT_REACH);
  };
  const open = (link: Link, dropOther: () => void) => {
    if (finished || session) return false;
    dropOther();
    timers.forEach(clearTimeout);
    session = openRoom(code, false, link, ev, release);
    return true;
  };

  const tryRelay = () => {
    if (relayTried || finished || session) return;
    relayTried = true;
    let joined = false;
    let knocks = 0;
    let settled = false;
    const knockOn = (client: Relay) => client.publish(toHost, JSON.stringify({ sid, knock: true }));
    // knock until the host answers (the first can land before the subscription is live)
    const knock = () => {
      if (joined || finished || session) return;
      // only count once every broker has answered or not, as the host may be on a slow one
      if (settled && knocks++ >= 5) {
        relayDone = true;
        if (!directError) directError = NO_ROOM;
        return maybeGiveUp();
      }
      clients.forEach(knockOn);
      timers.push(setTimeout(knock, 1000));
    };
    const meet = (client: Relay) => {
      if (finished || session) return client.close();
      clients.push(client);
      client.subscribe(toGuest);
      let mine = false;
      client.onMessage((_, payload) => {
        const e = parse(payload);
        if (!e || (e.sid !== sid && e.sid !== "*")) return;
        if (e.full) return giveUp("That room is full.");
        if (e.welcome && !joined) {
          joined = mine = open({ send: (m) => client.publish(toHost, JSON.stringify({ sid, m })), drop: () => {} }, () => {
            peer?.destroy();
            clients.filter((c) => c !== client).forEach((c) => c.close());
          });
        } else if (e.m && mine) session?.receive(e.m);
      });
      client.onClose(() => (mine ? session?.lost() : undefined));
      if (clients.length === 1) knock();
      else knockOn(client);
    };
    const all = relays(`rg-${code}-${sid}`, { topic: toHost, payload: JSON.stringify({ sid, m: { type: "leave" } }) }, meet);
    void all.then((up) => {
      settled = true;
      if (up.length) return;
      relayDone = true;
      maybeGiveUp();
    });
  };

  timers.push(setTimeout(() => tryRelay(), RELAY_AFTER_MS));
  timers.push(setTimeout(() => giveUp(CANT_REACH), CONNECT_TIMEOUT_MS));

  try {
    peer = await makePeer();
  } catch {
    directError = "";
    tryRelay();
    return release;
  }
  if (finished) {
    peer.destroy();
    return release;
  }
  const direct = peer;
  direct.on("open", () => {
    const conn = direct.connect(ID_PREFIX + code, { reliable: true });
    let mine = false;
    conn.on("open", () => {
      mine = open({ send: (m) => conn.open && conn.send(m), drop: () => conn.close() }, () => clients.forEach((c) => c.close()));
      if (!mine) conn.close();
    });
    conn.on("data", (raw) => {
      if (mine) session?.receive(raw as Message);
    });
    conn.on("close", () => (mine ? session?.lost() : undefined));
    conn.on("iceStateChanged", (state) => {
      if (state !== "failed" || mine) return;
      directError ??= "";
      tryRelay();
      maybeGiveUp();
    });
  });
  direct.on("error", (e) => {
    if (session) return;
    directError = friendly(e);
    tryRelay();
    maybeGiveUp();
  });
  return release;
}
