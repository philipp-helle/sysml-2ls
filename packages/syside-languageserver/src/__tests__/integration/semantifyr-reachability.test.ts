import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { URI } from "vscode-uri";
import type { LangiumDocument } from "langium";
import type { Diagnostic } from "vscode-languageserver";
import type { SysMLSharedServices } from "../../services/services.js";
import type { SysMLBuildOptions } from "../../services/shared/workspace/document-builder.js";
import {
    mapSemantifyrTraceToSysML,
    mapSysMLNamespaceToSemantifyr,
} from "../../services/lsp/semantifyr/SemantifyrMapper.js";
import {
    elementPath,
    resolveElementPath,
} from "../../services/lsp/semantifyr/SemantifyrElementPath.js";
import { hashModelText } from "../../services/lsp/semantifyr/SemantifyrNameMap.js";
import type { Namespace } from "#generated/ast.js";
import { setupServicesWithStdlib } from "./stdlib-fixture.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const modelRoot = path.resolve(currentDir, "..", "resources", "semantifyr-reachability");
const checkedFile = path.join(modelRoot, "functional-analysis", "CrossStreetVerification.sysml");

describe("the translation of a model spread over packages and files", () => {
    let shared: SysMLSharedServices;
    let documents: LangiumDocument[];

    function documentOf(file: string): LangiumDocument {
        return documents.find((document) => {
            return document.uri.fsPath === file;
        })!;
    }

    function translate(file = checkedFile): ReturnType<typeof mapSysMLNamespaceToSemantifyr> {
        return mapSysMLNamespaceToSemantifyr(documentOf(file).parseResult.value as Namespace);
    }

    function errors(document: LangiumDocument): string[] {
        return [
            ...document.parseResult.parserErrors.map((error) => {
                return `${document.uri.fsPath}: ${error.message}`;
            }),
            ...(document.diagnostics ?? [])
                .filter((diagnostic: Diagnostic) => {
                    return diagnostic.severity === 1;
                })
                .map((diagnostic) => {
                    return `${document.uri.fsPath}:${diagnostic.range.start.line + 1}: ${diagnostic.message}`;
                }),
        ];
    }

    beforeAll(async () => {
        ({ shared } = await setupServicesWithStdlib());
        const files = (await fs.readdir(modelRoot, { recursive: true })).filter((file) => {
            return file.endsWith(".sysml");
        });
        documents = await Promise.all(
            [
                path.resolve(currentDir, "..", "..", "..", "library", "Verification.sysml"),
                ...files.map((file) => {
                    return path.join(modelRoot, file);
                }),
            ].map((file) => {
                return shared.workspace.LangiumDocuments.getOrCreateDocument(URI.file(file));
            })
        );
        await shared.workspace.DocumentBuilder.build(documents, <SysMLBuildOptions>{
            validation: { categories: ["built-in", "fast"] },
            standalone: false,
        });
    }, 180_000);

    it("translates a check and the requirement of another file it verifies, and nothing the check does not reach", () => {
        const { oxsts, diagnostics } = translate();
        const lines = oxsts?.split("\n").map((line) => {
            return line.trim().replace(/ \{$/, "");
        });

        expect(documents.flatMap(errors)).toEqual([]);
        expect(diagnostics).toEqual([]);
        expect(lines).toContain("class SignalSystem : Part");
        expect(lines).toContain(
            "contains walkOnlyWhileAllRed: Constraint subsets verifiedRequirements"
        );
        expect(oxsts).not.toContain("class Pedestrian");
        expect(oxsts).not.toContain("safeCrossing");
    });

    it("names every entry of another file by that file and its path there, with the file's hash", () => {
        const nameMap = translate().nameMap!;
        const elsewhere = nameMap.entries.filter((entry) => {
            return entry.document !== undefined;
        });
        const unresolved = elsewhere.filter((entry) => {
            const document = documentOf(path.resolve(path.dirname(checkedFile), entry.document!));
            const element = resolveElementPath(
                document.parseResult.value as Namespace,
                entry.sysml.replace(/\[\d+\]$/, "")
            );
            return !element || elementPath(element) !== entry.sysml;
        });

        expect(elsewhere.length).toBeGreaterThan(10);
        expect(unresolved).toEqual([]);
        expect(nameMap.documents).toEqual(
            Object.fromEntries(
                [
                    "../definitions/SignalSystem.sysml",
                    "../definitions/Signals.sysml",
                    "../definitions/SystemInterfaces.sysml",
                    "../requirements/SystemRequirements.sysml",
                ].map((file) => {
                    const document = documentOf(path.resolve(path.dirname(checkedFile), file));
                    return [file, hashModelText(document.textDocument.getText())];
                })
            )
        );
    });

    it("refuses an unsupported construct of another file that a check reaches", async () => {
        const file = path.join(
            modelRoot,
            "functional-analysis",
            "CrossStreetContextVerification.sysml"
        );
        const uri = URI.file(file);
        const document = shared.workspace.LangiumDocumentFactory.fromString(
            `package CrossStreetContextVerification {
                verification def CheckContext {
                    subject context : CrossStreetAnalysis::CrossStreetContext;
                    objective {
                        require constraint { true }
                    }
                }
            }`,
            uri
        );
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        documents.push(document);
        const { oxsts, diagnostics } = translate(file);
        documents.pop();
        shared.workspace.LangiumDocuments.deleteDocument(uri);
        shared.workspace.IndexManager.remove(uri);
        const environment = documentOf(path.join(modelRoot, "definitions", "Environment.sysml"));

        expect(oxsts).toBeUndefined();
        expect(
            diagnostics.map((diagnostic) => {
                return {
                    code: diagnostic.code,
                    uri: diagnostic.uri,
                    text: environment.textDocument.getText(diagnostic.range),
                };
            })
        ).toEqual([
            {
                code: "attributeRealOrEnumeration",
                uri: environment.uri.toString(),
                text: "attribute patience : Real;",
            },
        ]);
    });

    it("translates the supertype of another file that a checked part definition specializes", async () => {
        const file = path.join(
            modelRoot,
            "functional-analysis",
            "CrossStreetBlockVerification.sysml"
        );
        const uri = URI.file(file);
        const document = shared.workspace.LangiumDocumentFactory.fromString(
            `package CrossStreetBlockVerification {
                private import ScalarValues::Boolean;

                part def CrossStreetBlock :> SignalSystem::SignalSystem {
                    attribute observed : Boolean := false;
                }

                verification def CheckBlock {
                    subject block : CrossStreetBlock;
                    objective {
                        require constraint { block.observed or not block.observed }
                    }
                }
            }`,
            uri
        );
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: false,
            standalone: false,
        });
        documents.push(document);
        const { oxsts, nameMap, diagnostics } = translate(file);
        documents.pop();
        shared.workspace.LangiumDocuments.deleteDocument(uri);
        shared.workspace.IndexManager.remove(uri);
        const lines = oxsts?.split("\n").map((line) => {
            return line.trim().replace(/ \{$/, "");
        });

        expect(diagnostics).toEqual([]);
        expect(lines).toContain("class CrossStreetBlock : SignalSystem");
        expect(lines).toContain("class SignalSystem : Part");
        expect(Object.keys(nameMap!.documents!)).toContain("../definitions/SignalSystem.sysml");
    });

    it("generates the trace of a check whose system lives in another file, which SysIDE validates", async () => {
        const report = JSON.parse(
            await fs.readFile(
                path.join(modelRoot, "etc", "walk-eventually-shown.report.json"),
                "utf-8"
            )
        ) as unknown;
        const trace = mapSemantifyrTraceToSysML(
            documentOf(checkedFile).parseResult.value as Namespace,
            {
                report,
                nameMap: translate().nameMap,
            }
        );
        const uri = URI.file(path.join(modelRoot, "etc", "walk-eventually-shown.trace.sysml"));
        const document = shared.workspace.LangiumDocumentFactory.fromString(trace, uri);
        shared.workspace.LangiumDocuments.addDocument(document);
        await shared.workspace.DocumentBuilder.build([document], <SysMLBuildOptions>{
            validation: true,
            standalone: false,
        });
        const found = errors(document);
        shared.workspace.LangiumDocuments.deleteDocument(uri);
        shared.workspace.IndexManager.remove(uri);

        expect(trace).toContain("private import Signals::RequestCrossing;");
        expect(found).toEqual([]);
    }, 180_000);
});
