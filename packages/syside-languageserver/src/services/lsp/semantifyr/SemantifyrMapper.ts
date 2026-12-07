import { AstUtils } from "langium";
import type { Range } from "vscode-languageserver";
import { isVerificationCaseDefinition, type Namespace } from "#generated/ast.js";
import { SemantifyrModelMapper, type SemantifyrMapping } from "./SemantifyrModelMapper.js";
import { packagedMembers } from "./SemantifyrReach.js";
import { SemantifyrTraceGenerator } from "./SemantifyrTraceGenerator.js";
import { readTraceInput, type SemantifyrTraceParameters } from "./SemantifyrTraceInput.js";

export type { SemantifyrDiagnostic, SemantifyrMapping } from "./SemantifyrModelMapper.js";
export type { SemantifyrNameMap } from "./SemantifyrNameMap.js";
export type { SemantifyrTraceParameters } from "./SemantifyrTraceInput.js";
export { SemantifyrTraceError } from "./SemantifyrTraceInput.js";
export { semantifyrConstructTable } from "./SemantifyrConstructs.js";

export const semantifyrFileExtension = ".semantifyr";

export function semantifyrFileUri(sysmlUri: string): string {
    return sysmlUri.replace(/\.sysml$/, "") + semantifyrFileExtension;
}

export function mapSysMLNamespaceToSemantifyr(model: Namespace): SemantifyrMapping {
    return new SemantifyrModelMapper(
        model,
        AstUtils.getDocument(model).textDocument.getText()
    ).map();
}

export interface SemantifyrVerificationCase {
    name: string;
    range: Range;
}

export function findSemantifyrVerificationCases(model: Namespace): SemantifyrVerificationCase[] {
    return packagedMembers(model).flatMap((element) => {
        if (!isVerificationCaseDefinition(element) || !element.declaredName || !element.$cstNode) {
            return [];
        }
        return [
            {
                name: element.declaredName,
                range: element.$cstNode.range,
            },
        ];
    });
}

// the input comes from JSON, so its shape is checked before it is read
export function mapSemantifyrTraceToSysML(
    model: Namespace,
    parameters: SemantifyrTraceParameters
): string {
    return new SemantifyrTraceGenerator(model, readTraceInput(parameters)).generate();
}
