// A TCP proxy in front of a local port that can freeze like a paused container: the connections stay open,
// but no byte moves in either direction until thaw(), which delivers everything that was held.
import type { Socket, TCPSocketListener } from "bun";

export interface FreezableProxyOptions {
  // false: the server never learns that a client closed, like a FIN lost on the way.
  forwardClientClose?: boolean;
}

export interface FreezableProxy {
  readonly port: number;
  // Accept-order index of every connection whose client side closed.
  readonly clientCloses: number[];
  freeze(): void;
  thaw(): void;
  stop(): void;
}

interface Link {
  index: number;
  client: Socket;
  upstream: Socket | undefined;
  toUpstream: Uint8Array[];
  toClient: Uint8Array[];
  clientClosed: boolean;
}

function connectUpstream(targetPort: number, link: Link, flush: (link: Link) => void): void {
  Bun.connect({
    hostname: "127.0.0.1",
    port: targetPort,
    socket: {
      open: (upstream) => {
        link.upstream = upstream;
        flush(link);
      },
      data: (_upstream, data) => {
        link.toClient.push(Uint8Array.from(data));
        flush(link);
      },
      close: () => void link.client.end(),
      error: () => void link.client.end(),
    },
  }).catch(() => void link.client.end());
}

export function startFreezableProxy(targetPort: number, { forwardClientClose = true }: FreezableProxyOptions = {}): FreezableProxy {
  const links = new Map<Socket, Link>();
  const clientCloses: number[] = [];
  let frozen = false;
  let accepted = 0;

  // shortcut: ignores partial writes under backpressure, fine for the few small frames tests send.
  const flush = (link: Link): void => {
    if (frozen) return;
    for (const chunk of link.toClient.splice(0)) link.client.write(chunk);
    if (!link.upstream) return;
    for (const chunk of link.toUpstream.splice(0)) link.upstream.write(chunk);
    if (link.clientClosed && forwardClientClose) link.upstream.end();
  };

  const listener: TCPSocketListener = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (client) => {
        const link: Link = { index: accepted++, client, upstream: undefined, toUpstream: [], toClient: [], clientClosed: false };
        links.set(client, link);
        connectUpstream(targetPort, link, flush);
      },
      data: (client, data) => {
        const link = links.get(client);
        link?.toUpstream.push(Uint8Array.from(data));
        if (link) flush(link);
      },
      close: (client) => {
        const link = links.get(client);
        if (!link) return;
        clientCloses.push(link.index);
        link.clientClosed = true;
        flush(link);
      },
    },
  });

  return {
    port: listener.port,
    clientCloses,
    freeze: () => {
      frozen = true;
    },
    thaw: () => {
      frozen = false;
      for (const link of links.values()) flush(link);
    },
    stop: () => {
      listener.stop(true);
      for (const link of links.values()) {
        link.upstream?.end();
        link.client.end();
      }
    },
  };
}
