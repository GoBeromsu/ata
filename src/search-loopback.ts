import { realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import fetch from "node-fetch";
import { z } from "zod";
import type { Workspace } from "./config.ts";
import { readBounded, statIfPresent, UserError } from "./safety.ts";
import { normalizeVector } from "./search-embedding.ts";

const settings = z.strictObject({
  version: z.literal(1),
  endpoint: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1\/embeddings$/),
  model: z.string().regex(/^[\w./:-]{1,200}$/),
  dimensions: z.number().int().min(1).max(8192),
});
const response = z.object({
  model: z.string().optional(),
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
});

async function configuration(ws: Workspace) {
  const file = join(ws.state, "embedding.json");
  const unsafe = new UserError("Expected a private workspace embedding.json outside the vault.");
  if (!ws.vault || !ws.state.startsWith(ws.home + sep) || file.startsWith(ws.vault + sep)) throw unsafe;
  const dir = await statIfPresent(ws.state);
  if (
    !dir?.isDirectory() ||
    dir.mode & 0o077 ||
    (await realpath(ws.state)).normalize() !== ws.state.normalize()
  )
    throw unsafe;
  const info = await statIfPresent(file);
  if (
    !info?.isFile() ||
    info.nlink !== 1 ||
    info.mode & 0o077 ||
    info.uid !== dir.uid ||
    (process.getuid && info.uid !== process.getuid())
  )
    throw unsafe;
  const bytes = await readBounded(file, 4096);
  try {
    const config = settings.parse(JSON.parse(bytes.toString("utf8")));
    if (new URL(config.endpoint).href !== config.endpoint) throw unsafe;
    return config;
  } catch {
    throw new UserError("Invalid loopback embedding configuration.");
  }
}

export async function loopbackVectors(ws: Workspace) {
  const config = await configuration(ws);
  const { endpoint, model, dimensions } = config;
  const identity = JSON.stringify(config);
  async function check() {
    if (JSON.stringify(await configuration(ws)) !== identity)
      throw new UserError("Embedding configuration changed. Rebuild the index.");
  }
  async function batch(input: readonly string[], signal?: AbortSignal, authorize?: () => void) {
    signal?.throwIfAborted();
    await check();
    authorize?.();
    const timeout = AbortSignal.timeout(30_000);
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
    stop.throwIfAborted();
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, input }),
        agent: false,
        redirect: "manual",
        size: 8 * 1024 * 1024,
        signal: stop,
      });
      if (!res.ok) {
        if (res.body instanceof Readable) res.body.destroy();
        throw new UserError(`Local embedding request failed (HTTP ${res.status}).`);
      }
      const result = response.parse(await res.json());
      if ((result.model !== undefined && result.model !== model) || result.data.length !== input.length)
        throw new UserError("Unexpected local embedding model or batch length.");
      const vectors = result.data
        .sort((a, b) => a.index - b.index)
        .map((item, i) => {
          if (item.index !== i) throw new UserError("Invalid local embedding batch index.");
          return normalizeVector(item.embedding, dimensions);
        });
      await check();
      stop.throwIfAborted();
      return vectors;
    } catch (error) {
      stop.throwIfAborted();
      if (error instanceof UserError) throw error;
      throw new UserError("Local embedding request or response failed.");
    }
  }
  return { identity, dimensions, batch, check };
}
