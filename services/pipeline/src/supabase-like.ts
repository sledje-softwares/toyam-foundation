// The part of a supabase-js client the pipeline uses, typed structurally so the shared code has no npm import
// (Node type stripping and the Deno edge function, D76, resolve supabase-js differently: bare specifier vs npm:).
// The container passes `createClient(...)` from '@supabase/supabase-js', the edge function the one from
// 'npm:@supabase/supabase-js@2.119.0'; both satisfy this shape.
export type DbResult = { data: any; error: { message?: string; code?: string } | null };

export interface SupabaseLike {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<DbResult>;
  from(table: string): any;
  storage: {
    from(bucket: string): {
      download(path: string): PromiseLike<{ data: Blob | null; error: { message?: string } | null }>;
    };
  };
}
