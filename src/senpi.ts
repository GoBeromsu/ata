import type { Workspace } from "./config.ts";
import { type Request, replyText, respondCore, type Synthesis } from "./model-runtime.ts";

export * from "./model-runtime.ts";

export async function respond(ws: Workspace, job: Request) {
  return respondCore(ws, job, async (stop) => {
    if (job.mode === "research" || job.mode === "side" || !ws.vault) return [];
    const { registerKnowledgeTools } = await import("./knowledge-tools.ts");
    return registerKnowledgeTools(ws, job.items, stop, job);
  });
}

export async function synthesize(ws: Workspace, job: Synthesis) {
  return replyText(await respond(ws, { ...job, admission: {} }));
}
