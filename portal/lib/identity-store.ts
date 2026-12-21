import { getPool } from "@/lib/db";
import type { SupabaseAdmin, IdentityRow } from "@/lib/identity";

export function identityStore(): SupabaseAdmin {
  const db = getPool();
  return {
    async readIdentity(userId) {
      const { rows } = await db.query(
        "select coder_token, coder_user_id, coder_username from platform.coder_identity where user_id = $1",
        [userId],
      );
      return rows[0] ?? null;
    },
    async writeIdentity(row: IdentityRow) {
      await db.query(
        `insert into platform.coder_identity (user_id, coder_user_id, coder_username, coder_token)
         values ($1, $2, $3, $4)
         on conflict (user_id) do update set
           coder_user_id = excluded.coder_user_id,
           coder_username = excluded.coder_username,
           coder_token = excluded.coder_token`,
        [row.user_id, row.coder_user_id, row.coder_username, row.coder_token],
      );
    },
  };
}
