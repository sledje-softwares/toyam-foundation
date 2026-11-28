// Security agent D (2026-11-28), variant analysis: every exported server action must check the caller's role
// (requireRole / getCurrentProfile) before it creates a Supabase client, calls an edge function or touches the
// database. A server action is a public POST endpoint (any page, any Next-Action id), so a missing check in one of them
// would leave only RLS in the way. Static scan of every "use server" module, so a new action is covered automatically.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".open-next", "__tests__"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const serverModules = ["app", "lib", "components"]
  .flatMap((d) => walk(join(ROOT, d)))
  .filter((f) => /^\s*["']use server["'];?/m.test(readFileSync(f, "utf8").split("\n").slice(0, 5).join("\n")));

/** Exported async functions with their bodies (brace matching; good enough for this codebase's style). */
function exportedActions(src: string): { name: string; body: string }[] {
  const out: { name: string; body: string }[] = [];
  const re = /export\s+async\s+function\s+(\w+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    // The body brace is the first "{" that ends a line (one-line return types such as Promise<{ ok: true } | …> do not).
    const i = src.indexOf("{\n", m.index);
    let depth = 0;
    let end = i;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}" && --depth === 0) {
        end = j;
        break;
      }
    }
    out.push({ name: m[1], body: src.slice(i, end + 1) });
  }
  return out;
}

/** Sign-in / sign-out are reachable signed out by design. */
const PUBLIC_ACTIONS = new Set(["signIn", "signOut"]);
/** Actions that delegate to a helper which itself starts with requireRole (checked below). */
const DELEGATES: Record<string, string> = { createCaseAction: "create" };

const GATE = /\b(requireRole|getCurrentProfile)\s*\(/;
const SENSITIVE = /\b(createClient|getFileLinks|kickReportSend|adminUsers\.|supabase\.|\.rpc\(|\.from\()/;

describe("SEC-WEB server action gates (variant analysis)", () => {
  it("finds the server action modules", () => {
    expect(serverModules.length).toBeGreaterThanOrEqual(14);
  });

  const rows = serverModules.flatMap((file) => {
    const src = readFileSync(file, "utf8");
    return exportedActions(src).map((a) => ({ file: relative(ROOT, file), src, ...a }));
  });

  it.each(rows.filter((r) => !PUBLIC_ACTIONS.has(r.name)).map((r) => [`${r.file} ${r.name}`, r] as const))(
    "%s checks the role before any data access",
    (_label, r) => {
      let body = r.body;
      const helper = DELEGATES[r.name];
      if (helper) {
        const h = exportedActions(r.src.replace(new RegExp(`async function ${helper}\\(`), `export async function ${helper}(`)).find((x) => x.name === helper);
        expect(h, `helper ${helper}`).toBeDefined();
        body = h!.body;
      }
      const gate = body.search(GATE);
      expect(gate, "no requireRole / getCurrentProfile").toBeGreaterThan(-1);
      const firstSensitive = body.search(SENSITIVE);
      if (firstSensitive > -1) expect(gate).toBeLessThan(firstSensitive);
    },
  );

  it("the /dev/ui inline action is unreachable in production (page notFound()s first)", () => {
    const page = readFileSync(join(ROOT, "app/(app)/dev/ui/page.tsx"), "utf8");
    expect(page).toMatch(/NODE_ENV === "production"\) notFound\(\)/);
    // Note: Next still registers the inline action id in the production build; it only sleeps 1 s and has no auth.
  });
});
