import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeInMemoryStore,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import qrcode from "qrcode-terminal";
import path from "path";
import fs from "fs";
import type { ChannelAdapter, IncomingMessage, OutgoingMessage, ReactionEvent } from "../interface.js";
import { createChildLogger } from "../../config/logger.js";

const log = createChildLogger("whatsapp");

export class WhatsAppAdapter implements ChannelAdapter {
  readonly provider = "whatsapp";
  private sock: ReturnType<typeof makeWASocket> | null = null;
  private store = makeInMemoryStore({ logger: log as any });
  private sessionDir: string;

  constructor(sessionDir: string) {
    this.sessionDir = sessionDir;
    fs.mkdirSync(sessionDir, { recursive: true });
  }

  async start(handlers: {
    onMessage: (msg: IncomingMessage) => Promise<void>;
    onReaction: (reaction: ReactionEvent) => Promise<void>;
  }): Promise<void> {
    await this.connect(handlers);
  }

  private async connect(handlers: {
    onMessage: (msg: IncomingMessage) => Promise<void>;
    onReaction: (reaction: ReactionEvent) => Promise<void>;
  }): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(
      path.join(this.sessionDir, "baileys_auth"),
    );
    const { version } = await fetchLatestBaileysVersion();

    this.sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      logger: log as any,
    });

    this.store.bind(this.sock.ev);

    this.sock.ev.on("creds.update", saveCreds);

    this.sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        log.info("Scan QR code to pair WhatsApp:");
        qrcode.generate(qr, { small: true });
      }
      if (connection === "close") {
        const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        log.warn({ statusCode, shouldReconnect }, "WhatsApp connection closed");
        if (shouldReconnect) {
          setTimeout(() => this.connect(handlers), 5000);
        }
      } else if (connection === "open") {
        log.info("WhatsApp connection established");
      }
    });

    this.sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      for (const msg of messages) {
        if (!msg.message) continue;
        const body =
          msg.message.conversation ||
          msg.message.extendedTextMessage?.text ||
          "";
        if (!body) continue;

        const isGroup = msg.key.remoteJid?.endsWith("@g.us") ?? false;
        if (!isGroup) continue; // Only listen to group messages in v0

        const incoming: IncomingMessage = {
          providerId: msg.key.id!,
          channelExternalId: msg.key.remoteJid!,
          authorJid: msg.key.participant ?? msg.key.remoteJid!,
          body,
          sentAt: new Date((msg.messageTimestamp as number) * 1000),
          isFromMe: msg.key.fromMe ?? false,
          provider: "whatsapp",
        };
        try {
          await handlers.onMessage(incoming);
        } catch (err) {
          log.error({ err }, "onMessage handler error");
        }
      }
    });

    this.sock.ev.on("messages.reaction", async (reactions) => {
      for (const reaction of reactions) {
        const event: ReactionEvent = {
          messageId: reaction.key.id!,
          channelExternalId: reaction.key.remoteJid!,
          authorJid: reaction.key.participant ?? reaction.key.remoteJid!,
          emoji: reaction.reaction.text,
          removed: reaction.reaction.text === "",
        };
        try {
          await handlers.onReaction(event);
        } catch (err) {
          log.error({ err }, "onReaction handler error");
        }
      }
    });
  }

  async send(msg: OutgoingMessage): Promise<void> {
    if (!this.sock) throw new Error("WhatsApp not connected");
    await this.sock.sendMessage(msg.to, { text: msg.body });
  }

  async stop(): Promise<void> {
    this.sock?.end(undefined);
    this.sock = null;
  }
}
