import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileAction } from "../semantifyr-util.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const stdlibPath = path.join(repoRoot, "SysML-v2-Release", "sysml.library");
const languageServer = path.join(repoRoot, "packages", "syside-languageserver");
const model = path.join(languageServer, "src", "__tests__", "resources", "semantifyr-reachability");

describe("compile with a workspace", () => {
    let root: string;

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), "compile-workspace-"));
        vi.spyOn(process, "exit").mockImplementation((code) => {
            throw new Error(`exit ${code}`);
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await fs.rm(root, { recursive: true });
    });

    it("resolves the checked file's names in the workspace above its directory", async () => {
        await fs.cp(model, root, { recursive: true });
        await fs.copyFile(
            path.join(languageServer, "library", "Verification.sysml"),
            path.join(root, "Verification.sysml")
        );
        const output = path.join(root, "out", "check.semantifyr");

        await compileAction(
            path.join(root, "functional-analysis", "CrossStreetVerification.sysml"),
            stdlibPath,
            { workspace: root, output }
        );

        expect(await fs.readFile(output, "utf-8")).toContain("class SignalSystem : Part");
    }, 600_000);
});
