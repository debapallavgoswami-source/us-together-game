
import { DurableObject } from "cloudflare:workers";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/room/")) {
      const room = url.pathname.split("/")[2]?.toUpperCase();

      if (!room || !/^[A-Z0-9]{3,12}$/.test(room)) {
        return new Response("Invalid room code", { status: 400 });
      }

      const id = env.ROOMS.idFromName(room);
      return env.ROOMS.get(id).fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.players = new Map();
    this.place = "park";
    this.memories = [];
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket required", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const playerId = crypto.randomUUID();
    server.serializeAttachment({ playerId });

    server.addEventListener("message", e =>
      this.onMessage(server, playerId, e.data)
    );

    server.addEventListener("close", () => {
      this.players.delete(playerId);
      this.broadcast();
    });

    server.send(JSON.stringify({ type: "welcome", playerId }));

    return new Response(null, { status: 101, webSocket: client });
  }

  onMessage(ws, id, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === "create" || msg.type === "join") {
      if (this.players.size >= 2 && !this.players.has(id)) {
        ws.send(JSON.stringify({
          type: "error",
          message: "This room already has two players."
        }));
        return;
      }

      this.players.set(id, {
        name: String(msg.name || "Player").slice(0, 16),
        x: this.players.size ? 68 : 28,
        y: 25
      });

      this.broadcast();
      return;
    }

    const player = this.players.get(id);
    if (!player) return;

    if (msg.type === "move") {
      if (msg.direction === "left") player.x = Math.max(4, player.x - 5);
      if (msg.direction === "right") player.x = Math.min(88, player.x + 5);
      if (msg.direction === "up") player.y = Math.min(58, player.y + 5);
      if (msg.direction === "down") player.y = Math.max(8, player.y - 5);
    }

    if (msg.type === "place" &&
        ["cafe", "park", "beach", "cinema"].includes(msg.place)) {
      this.place = msg.place;
    }

    if (msg.type === "memory") {
      this.memories.push({
        by: player.name,
        label: String(msg.label || "A little moment").slice(0, 60)
      });

      if (this.memories.length > 40) this.memories.shift();
    }

    this.broadcast();
  }

  broadcast() {
    const state = {
      players: Object.fromEntries(this.players),
      place: this.place,
      memories: this.memories
    };

    const payload = JSON.stringify({ type: "state", state });

    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {}
    }
  }
}
