import { defineExtension, type OutboundTextHandler } from "eve/extension";
import { repairTgEmojiTags } from "../../repair.ts";

export { repairTgEmojiTags };

// Iva core exposes one trusted outbound-text capability (ADR-0037): the handler runs
// before rendering/splitting and before redactNotice/scanOutbound. The function itself
// stays pure and deterministic; timeout, rollback and trust enforcement are core duties.
const outboundText: OutboundTextHandler = (text) => repairTgEmojiTags(text);

export default defineExtension({
  manifest: {
    name: "tg-emoji-guard",
    outboundText: true,
  },
  outboundText,
});
