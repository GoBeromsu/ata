import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { koreanError } from "../src/error-language.ts";
import { localized, savedPage } from "../src/terminal/views.ts";

test("Result notices and saved note warnings have Korean text at the display boundary", async () => {
  const ko = (k: string) => k;
  for (const name of ["tasks.ts", "research.ts", "capture-template.ts"]) {
    const source = await readFile(join("src", name), "utf8");
    const calls = [
      ...source.matchAll(/(?:notices\.push|warnings\.add)\(\s*(["`])([\s\S]*?)\1\s*,?\s*\)/g),
    ];
    assert.ok(calls.length, name);
    for (const call of calls) {
      const message = (call[2] ?? "")
        .replace(/\$\{i === 0 [^}]+\}/, "Crossref")
        .replace(/\$\{[^}]+\}/g, "2");
      assert.match(localized(message, ko), /[가-힣]/, message);
      assert.match(koreanError(message), /[가-힣]/, message);
    }
  }
  const warnings = ["Source appended.", "Reflection appended.", "Unsupported placeholder left literal."];
  const receipt = {
    created: true,
    path: "Example.md",
    title: "Example",
    sha256: "digest",
    snapshot: "copy",
    warnings,
  };
  assert.deepEqual(savedPage(receipt, (_, en) => en).notes?.slice(1), warnings);
  const notes = savedPage(receipt, ko).notes?.slice(1);
  assert.equal(notes?.length, 3);
  for (const note of notes ?? []) assert.match(note, /[가-힣]/);
  for (const provider of ["Wikipedia", "Crossref"])
    assert.match(localized(`${provider} could not be reached.`, ko), new RegExp(`${provider}.*[가-힣]`));
});
// Exercise the actual lookup, not mere proximity to Hangul in source. Unknown
// expressions fail closed. Runtime-only arguments below are checked at their owner.
test("All UserError messages have Korean diagnostics, including account and model failures", async () => {
  const gaps = new Set<string>();
  for (const item of await readdir("src", { recursive: true, withFileTypes: true })) {
    if (!item.name.endsWith(".ts")) continue;
    const path = join(item.parentPath, item.name);
    const source = await readFile(path, "utf8");
    const check = (message: string) => {
      if (
        !/[가-힣]/.test(
          path.includes("terminal/") ? localized(message, (ko) => ko) : koreanError(message),
        )
      )
        gaps.add(`${path}: ${message}`);
    };
    for (const match of source.matchAll(
      /new\s+(?:UserError|Unconfirmed|RuleError|StaleAudit|IncompleteDeletion|RejectedQuestion|ModelUnavailable|CitationRejected|DamagedProfile|PassingError|AuthenticationFailed|DraftRequired)\s*\(\s*/g,
    )) {
      const input = source.slice(match.index + match[0].length);
      if (input.startsWith(")")) continue;
      if (
        item.name === "policy.ts" &&
        /^(?:error.message|ruleLocation\(ws\)|issue.reason ===)/.test(input)
      )
        continue; // forwarded rule diagnostics

      const literal = /^(["'])(.*?)\1(?=\s*[,)])/.exec(input);
      if (literal?.[2]) {
        check(literal[2]);
        continue;
      }
      if (input.startsWith("`")) {
        // Templates whose values change the grammar need both forms, not a blanket exemption.
        if (/^`\/\$\{cmd\} \$\{definition\.argumentHint\}`/.test(input)) continue; // localized command catalog
        if (input.startsWith("`ata would commit")) {
          for (const remote of ["No remote was found", "This repository has remotes (origin)"])
            check(
              `ata would commit this note and never push. ${remote}, and another tool may push the commit later. Accept that risk explicitly to use Git.`,
            );
          continue;
        }
        let text = input.split(/`\s*[,)](?=\s*(?:;|\)|\n))/)[0]?.slice(1) ?? "";
        text = text
          .replace(/\$\{signal\.aborted.*?\}/, "Cancelled")
          .replace(/\$\{prefix\}/g, "No complete response from fixture. ")
          .replace(/\$\{[^}]*\}/g, "400")
          .replaceAll("\\`", "`");
        check(text);
        continue;
      }
      if (/^(?:desk\.)?t\(/.test(input) && /[가-힣]/.test(input.split(");")[0] ?? "")) continue;
      if (/^(?:ko\s*\?|list.external ===)/.test(input) && /[가-힣]/.test(input.split(");")[0] ?? ""))
        continue;
      if (
        item.name === "accounts.ts" &&
        input.startsWith("changed()") &&
        /const changed = \(\) =>\s*t\("[가-힣]/.test(source)
      )
        continue;
      if (input.startsWith("limit ===") || input.startsWith("job ?")) {
        for (const v of (input.split(");")[0] ?? "").matchAll(/"([^"]+)"/g)) check(v[1] ?? "");
        continue;
      }
      if (/^(?:changedElsewhere|invalid|unmanaged|stopped)\b/.test(input)) {
        const name = input.split(/\W/)[0];
        const value = source.match(new RegExp(`const ${name} =\\s*"(.+?)";`))?.[1];
        if (value) {
          check(value);
          continue;
        }
        if (item.name === "model-runtime.ts" && name === "stopped") continue; // stop() literals checked below
      }
      if (item.name === "auth.ts" && /^(?:reason,|explain\(error\))/.test(input)) continue; // providerFailure and safety.explain
      if (item.name === "library.ts" && input.startsWith("failure)")) continue; // openDefault callers below
      gaps.add(`${path}: unclassified ${input.slice(0, 65)}`);
    }
    if (item.name === "auth.ts")
      for (const m of (source.split("const admissionMessages:")[1]?.split("};")[0] ?? "").matchAll(
        /: "(.+?)"/g,
      ))
        check(m[1] ?? "");
    for (const m of source.matchAll(/\bstop\(\s*"(.+?)"\)/g)) check(m[1] ?? "");
    if (item.name === "library.ts")
      for (const m of source.matchAll(/await openDefault\([^;]+?signal,\s*"(.+?)"/g)) check(m[1] ?? "");
  }
  for (const message of [
    "Cannot verify the same account. Check the selected account in Senpi before sending.",
    "This account will be used. Press Enter to send.",
    "Project access changed. Reopen the original project.",
    "Note access changed. Review the question.",
    "Publication interrupted. Inspect recovery operation 123 before retrying.",
    "Draft held: 123",
    "Stopped waiting. The Aside task may still be running. Check Aside before retrying.",
  ]) {
    if (!/[가-힣]/.test(koreanError(message))) gaps.add(message);
  }
  assert.deepEqual([...gaps], []);
});
