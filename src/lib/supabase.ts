import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const environmentSchema = z.object({
  url: z.string().url(),
  key: z.string().min(1),
});

let supabaseClient: SupabaseClient | null = null;

export function getSupabaseClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url && !key) return null;

  const parsed = environmentSchema.safeParse({ url, key });
  if (!parsed.success) {
    throw new Error("Supabase URL or anon key is invalid. Check .env.local.");
  }

  if (!supabaseClient) {
    supabaseClient = createClient(parsed.data.url, parsed.data.key);
  }
  return supabaseClient;
}
