export type ChatType = "direct" | "group";
export type MemberRole = "admin" | "member";

export interface User {
   id: string;
   username: string;
   displayName: string;
   createdAt: Date;
}

export interface Chat {
   id: string;
   type: ChatType;
   name: string | null;
   createdBy: string | null;
   createdAt: Date;
   lastMessageAt: Date | null;
}

export interface ChatWithMembers extends Chat {
   memberIds: string[];
}

export interface ChatMember {
   chatId: string;
   userId: string;
   role: MemberRole;
   joinedAt: Date;
}

// Shape returned to clients; Firestore timestamps are sent as ISO strings.
export interface Message {
   id: string;
   chatId: string;
   senderId: string;
   text: string;
   createdAt: string;
   editedAt: string | null;
   deleted: boolean;
   readBy: Record<string, string>;
}

export interface LastSeen {
   chatId: string;
   userId: string;
   messageId: string;
   messageCreatedAt: string;
   updatedAt: string;
}
