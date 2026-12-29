import { basename, dirname, join } from "node:path";
import type { Note } from "./vault.ts";

export function relations(note: Note) {
  const targets = new Set<string>();
  const add = (value: string) => {
    const path = value.split(/[|#]/, 1)[0]?.trim();
    if (path && !path.includes(":")) targets.add(path.normalize());
  };
  for (const line of note.lines) {
    for (const match of line.matchAll(/\[\[([^\]\n]+)\]\]/g)) if (match[1]) add(match[1]);
  }
  for (const key of ["related", "relations", "links", "parent", "children", "source", "up"]) {
    const field = note.meta[key];
    for (const v of Array.isArray(field) ? field : [field])
      if (typeof v === "string" && !v.includes("[[")) add(v);
  }
  return [...targets];
}

const stem = (path: string) => path.normalize().replace(/\.(md|markdown)$/i, "");

export function adjacency(
  links: ReadonlyMap<string, readonly string[]>,
  missing?: (from: string, target: string) => void,
) {
  const names = new Map<string, string | undefined>();
  const edges = new Map<string, Set<string>>();
  for (const path of links.keys()) {
    for (const key of new Set([stem(path), stem(basename(path))]))
      names.set(key, names.has(key) ? undefined : path);
    edges.set(path, new Set());
  }
  for (const [from, targets] of links) {
    for (const target of targets) {
      const key = stem(target);
      const to = names.get(stem(join(dirname(from), target))) ?? names.get(key);
      if (!to) {
        missing?.(from, target);
        continue;
      }
      if (to === from) continue;
      edges.get(from)?.add(to);
      edges.get(to)?.add(from);
    }
  }
  return edges;
}
export function graph(links: ReadonlyMap<string, readonly string[]>) {
  const edges = adjacency(links);
  return (seeds: string[], visible: (path: string) => boolean) => {
    const visited = new Set(seeds);
    const routes: string[][] = [];
    let frontier = seeds.map((path) => [path]);
    for (let hop = 0; hop < 2; hop++) {
      const next: string[][] = [];
      for (const route of frontier) {
        for (const path of edges.get(route.at(-1) ?? "") ?? []) {
          if (visited.has(path) || !visible(path)) continue;
          visited.add(path);
          next.push([...route, path]);
        }
      }
      routes.push(...next);
      frontier = next;
    }
    return routes;
  };
}
