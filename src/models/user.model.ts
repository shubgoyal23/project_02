import { query, type Queryable } from "../db/postgres.js";
import type { User } from "../types/index.js";

interface UserRow {
   id: string;
   username: string;
   display_name: string;
   created_at: Date;
}

const toUser = (r: UserRow): User => ({
   id: r.id,
   username: r.username,
   displayName: r.display_name,
   createdAt: r.created_at,
});

export const createUser = async (username: string, displayName: string): Promise<User> => {
   const rows = await query<UserRow>(
      `INSERT INTO users (username, display_name) VALUES ($1, $2) RETURNING *`,
      [username, displayName]
   );
   return toUser(rows[0]!);
};

export const findUserById = async (id: string): Promise<User | null> => {
   const rows = await query<UserRow>(`SELECT * FROM users WHERE id = $1`, [id]);
   return rows[0] ? toUser(rows[0]) : null;
};

// Returns the ids from `ids` that have no user row.
export const missingUserIds = async (ids: string[], db?: Queryable): Promise<string[]> => {
   if (ids.length === 0) return [];
   const rows = await query<{ id: string }>(
      `SELECT id FROM users WHERE id = ANY($1::uuid[])`,
      [ids],
      db
   );
   const found = new Set(rows.map((r) => r.id));
   return ids.filter((id) => !found.has(id));
};

export const listUsers = async (offset: number): Promise<User[]> => {
   const rows = await query<UserRow>(
      "SELECT * FROM users ORDER BY created_at, id LIMIT 100 OFFSET $1",
      [offset]
   );
   return rows.map(toUser);
};
