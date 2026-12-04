import { publicKeyProblem } from "./public-key";

export function supabaseEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY (see .env.example).",
    );
  }
  const problem = publicKeyProblem(anonKey);
  if (problem) throw new Error(problem);
  return { url, anonKey };
}
