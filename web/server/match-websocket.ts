import type { Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { allowedOrigin, gateway } from "./gateway.ts";
import type { MatchInput, MatchSocketTransport } from "./match-transport.ts";

export function attachMatchWebSockets(server: Server, input: (packet: MatchInput) => boolean): MatchSocketTransport & { close(): void } {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16_384, perMessageDeflate: false });
  let local: Awaited<ReturnType<typeof gateway>> | undefined;
  server.on("upgrade", (request, socket, head) => {
    const origin = request.headers.origin || "";
    if (request.url !== "/socket" || !allowedOrigin(origin)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (connection) => {
      // Listen before opening the database gateway so early network errors are handled.
      connection.on("error", () => connection.terminate());
      void gateway().then((hub) => {
        local = hub;
        if (connection.readyState === WebSocket.OPEN) return hub.accept(connection, origin, input);
      }).catch(() => connection.close(1013, "Server unavailable"));
    });
  });

  return {
    hasPeer: peer => local?.hasPeer(peer) ?? false,
    deliver: (packet, snapshot) => local?.deliver(packet, snapshot) ?? false,
    close() {
      for (const connection of sockets.clients) connection.close(1012, "Server restarting");
      sockets.close();
    },
  };
}
