/**
 * Channel adapter interface — provider-agnostic message ingestion.
 * Any new channel (Signal, Telegram, email) implements this interface.
 */

export interface IncomingMessage {
  providerId: string;          // provider-native message ID
  channelExternalId: string;   // provider-native group/chat ID
  channelDisplayName?: string;
  authorJid: string;           // author identifier in provider's format
  body: string;                // raw message body
  sentAt: Date;
  isFromMe: boolean;
  provider: "whatsapp" | "telegram" | "signal" | "email";
}

export interface OutgoingMessage {
  to: string;                  // JID or channel ID
  body: string;
  replyToId?: string;          // optional: in-thread reply
}

export interface ReactionEvent {
  messageId: string;           // provider-native ID of the reacted-to message
  channelExternalId: string;
  authorJid: string;
  emoji: string;               // e.g. "👍", "❌"
  removed: boolean;
}

export interface ChannelAdapter {
  readonly provider: string;
  /** Start listening. Call onMessage for each new message, onReaction for reactions. */
  start(handlers: {
    onMessage: (msg: IncomingMessage) => Promise<void>;
    onReaction: (reaction: ReactionEvent) => Promise<void>;
  }): Promise<void>;
  /** Send a message or DM. */
  send(msg: OutgoingMessage): Promise<void>;
  /** Graceful shutdown. */
  stop(): Promise<void>;
}
