import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

const environmentSchema = z.object({
  url: z.string().url(),
  key: z.string().min(1),
});

export function getSupabaseClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url && !key) return null;

  const parsed = environmentSchema.safeParse({ url, key });
  if (!parsed.success) {
    throw new Error("Supabase URL or anon key is invalid. Check .env.local.");
  }

  return createClient(parsed.data.url, parsed.data.key);
}
