import type { ConversationMeta } from "./types.ts";

/**
 * Puts lanes with the chat they belong to. `mains` are the chats that stand on their own, latest use of
 * them or a lane first. A lane does too when its main chat is gone, or when only the lane is pinned.
 */
export function sortLanes(chats: ConversationMeta[]) {
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  // In the cloud a lane can have lanes, so this goes all the way up.
  const mainOf = (chat: ConversationMeta) => {
    const seen = new Set<ConversationMeta>();
    let main = chat;
    for (let next; (next = main.parent && byId.get(main.parent)); main = next) {
      if (seen.has(next)) return chat;
      seen.add(next);
    }
    return main;
  };
  const mains: ConversationMeta[] = [];
  const lanes = new Map<string, ConversationMeta[]>();
  for (const chat of chats) {
    const main = mainOf(chat);
    if (main === chat || (chat.pinned && !main.pinned)) mains.push(chat);
    else if (lanes.has(main.id)) lanes.get(main.id)!.push(chat);
    else lanes.set(main.id, [chat]);
  }
  const used = (chat: ConversationMeta) => Math.max(chat.updatedAt, ...(lanes.get(chat.id) ?? []).map((lane) => lane.updatedAt));
  return { mains: mains.sort((a, b) => used(b) - used(a)), lanes };
}
