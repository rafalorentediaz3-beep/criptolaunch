import type { Controls } from "../lib/soccer.ts";
import type { EventPacket } from "./postgres.ts";

export type MatchInput = { peer: string; address: string; sequence?: number; controls?: Controls };

export type MatchSocketTransport = {
  hasPeer(peer: string): boolean;
  deliver(packet: EventPacket, snapshot?: boolean): boolean;
};

/** Persistent room changes stay ordered. Live frames may be skipped in favor of a newer frame. */
export function createMatchDelivery(
  local: MatchSocketTransport | undefined,
  flush: () => Promise<void>,
  publish: (packet: EventPacket) => Promise<void>,
  failed: () => void,
) {
  let outgoing = Promise.resolve();
  const pending = new Map<string, number>();

  function enqueue(task: () => Promise<void>) {
    outgoing = outgoing.then(task).catch(failed);
  }

  return {
    send(packet: EventPacket, snapshot = false) {
      const { peer } = packet;
      if (snapshot && local?.hasPeer(peer)) {
        // Never send a frame ahead of an earlier room transition for this peer.
        if (!pending.has(peer)) local.deliver(packet, true);
        return;
      }

      pending.set(peer, (pending.get(peer) ?? 0) + 1);
      enqueue(async () => {
        try {
          await flush();
          if (!local?.deliver(packet)) await publish(packet);
        } finally {
          const count = (pending.get(peer) ?? 1) - 1;
          if (count) pending.set(peer, count);
          else pending.delete(peer);
        }
      });
    },
    enqueue,
    drain: () => outgoing,
  };
}
