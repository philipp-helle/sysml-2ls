/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from "vitest";
import { URI } from "vscode-uri";
import { createSysMLServices } from "../../sysml-module.js";
import { SysMLNodeFileSystem } from "../../node/node-file-system-provider.js";
import { documentToGraph } from "../../bridge/model-extractor.js";
import type { SysMLGraph } from "../../bridge/types.js";
import type { SysMLBuildOptions } from "../../services/shared/workspace/document-builder.js";

const TEST_BUILD_OPTIONS = {
    standardLibrary: false as const,
    defaultBuildOptions: { standalone: true },
    logStatistics: false,
};

async function parseText(text: string): Promise<SysMLGraph> {
    const services = createSysMLServices(SysMLNodeFileSystem, TEST_BUILD_OPTIONS);
    const factory = services.shared.workspace.LangiumDocumentFactory;
    const doc = factory.fromString(text, URI.file("test.sysml"));
    await services.shared.workspace.DocumentBuilder.build([doc], <SysMLBuildOptions>{
        validationChecks: "none",
        standardLibrary: "none",
        standalone: true,
    });
    return documentToGraph(doc as any);
}

describe("documentToGraph", () => {
    it("extracts a package element", async () => {
        const graph = await parseText("package TestPkg { }");
        const pkg = graph.elements.find((e) => e.name === "TestPkg");
        expect(pkg).toBeDefined();
        expect(pkg!.kind).toBe("Package");
        expect(pkg!.parentId).toBeNull();
    });

    it("extracts a part definition inside a package", async () => {
        const graph = await parseText("package TestPkg { part def Engine { } }");
        const engine = graph.elements.find((e) => e.name === "Engine");
        expect(engine).toBeDefined();
        expect(engine!.kind).toBe("PartDefinition");
        expect(engine!.parentId).toBe("TestPkg");
        expect(engine!.isAbstract).toBe(false);
    });

    it("flags abstract elements", async () => {
        const graph = await parseText("package P { abstract part def Vehicle { } }");
        const v = graph.elements.find((e) => e.name === "Vehicle");
        expect(v!.isAbstract).toBe(true);
    });

    it("extracts a specialization relationship", async () => {
        const graph = await parseText(
            "package P { part def Vehicle { } part def Car specializes Vehicle { } }"
        );
        const rel = graph.relationships.find((r) => r.kind === "specialization");
        expect(rel).toBeDefined();
        expect(rel!.sourceId).toContain("Car");
        expect(rel!.targetId).toContain("Vehicle");
    });

    it("extracts a feature typing relationship", async () => {
        const graph = await parseText(
            "package P { part def Engine { } part car { part eng : Engine; } }"
        );
        const rel = graph.relationships.find((r) => r.kind === "featureTyping");
        expect(rel).toBeDefined();
        expect(rel!.sourceId).toContain("eng");
        expect(rel!.targetId).toContain("Engine");
    });

    it("returns empty arrays for empty input", async () => {
        const graph = await parseText("");
        expect(graph.elements).toHaveLength(0);
        expect(graph.relationships).toHaveLength(0);
    });
});
