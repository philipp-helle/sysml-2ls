import { AstUtils, type AstNode, type LangiumDocument } from "langium";
import {
    isAllocationUsage,
    isAnnotatingElement,
    isDependency,
    isElementReference,
    isImport,
    isItemDefinition,
    isMetadataUsage,
    isOwningMembership,
    isPackage,
    isPartDefinition,
    isPortDefinition,
    isRequirementUsage,
    isSatisfyRequirementUsage,
    isStateDefinition,
    isVerificationCaseDefinition,
    type Element,
    type Namespace,
} from "#generated/ast.js";

export function isAnnotation(element: AstNode | undefined): boolean {
    return isAnnotatingElement(element) || isMetadataUsage(element);
}

export function isTraceLink(element: AstNode | undefined): boolean {
    return (
        isSatisfyRequirementUsage(element) || isAllocationUsage(element) || isDependency(element)
    );
}

function isContainer(node: AstNode | undefined): boolean {
    return isPackage(node) || (node !== undefined && node.$container === undefined);
}

function isPackaged(node: AstNode): boolean {
    return isOwningMembership(node.$container) && isContainer(node.$container.$container);
}

export function packagedMembers(namespace: Namespace): Element[] {
    return namespace.children.flatMap((membership) => {
        const member = isOwningMembership(membership) ? membership.target : undefined;
        if (isPackage(member)) {
            return packagedMembers(member);
        }
        return member ? [member] : [];
    });
}

function isDefinitionRoot(element: Element): boolean {
    return (
        isPartDefinition(element) ||
        isPortDefinition(element) ||
        isItemDefinition(element) ||
        isStateDefinition(element)
    );
}

function isWalked(element: Element): boolean {
    return (
        isDefinitionRoot(element) ||
        isVerificationCaseDefinition(element) ||
        isRequirementUsage(element)
    );
}

function referencedMembers(element: Element): Element[] {
    const members: Element[] = [];
    const iterator = AstUtils.streamAst(element).iterator();
    for (let next = iterator.next(); !next.done; next = iterator.next()) {
        const node = next.value;
        if (isAnnotation(node) || isImport(node) || isTraceLink(node)) {
            iterator.prune();
            continue;
        }
        if (!isElementReference(node)) {
            continue;
        }
        for (const part of node.parts) {
            let current: AstNode | undefined = part.ref;
            if (!current || isContainer(current) || AstUtils.getDocument(current).isStandard) {
                continue;
            }
            while (current && !isPackaged(current)) {
                current = current.$container;
            }
            if (current) {
                members.push(current as Element);
            }
        }
    }
    return members;
}

// relative, so that a name map holds where the same files are copied
export function documentPath(model: Namespace, document: LangiumDocument): string {
    const from = AstUtils.getDocument(model).uri.path.split("/").slice(0, -1);
    const to = document.uri.path.split("/");
    let common = 0;
    while (common < from.length && common < to.length - 1 && from[common] === to[common]) {
        common++;
    }
    const up = from.slice(common).map(() => {
        return "..";
    });
    return [...up, ...to.slice(common)].join("/");
}

// the checked file's top-level definitions stay roots, so that a file of definitions translates as before
export function reach(model: Namespace): { elements: Element[]; documents: LangiumDocument[] } {
    const topLevel = model.children.flatMap((membership) => {
        return isOwningMembership(membership) && membership.target ? [membership.target] : [];
    });
    const roots = packagedMembers(model).filter((element) => {
        return (
            isVerificationCaseDefinition(element) ||
            (topLevel.includes(element) && isDefinitionRoot(element))
        );
    });
    const reached = new Set<Element>(roots);
    const documents = [AstUtils.getDocument(model)];
    const queue = [...roots];
    while (queue.length > 0) {
        const element = queue.shift()!;
        if (!isWalked(element)) {
            continue;
        }
        for (const member of referencedMembers(element)) {
            if (reached.has(member)) {
                continue;
            }
            reached.add(member);
            queue.push(member);
            const document = AstUtils.getDocument(member);
            if (!documents.includes(document)) {
                documents.push(document);
            }
        }
    }
    return {
        elements: documents.flatMap((document) => {
            return packagedMembers(document.parseResult.value as Namespace).filter((element) => {
                return reached.has(element);
            });
        }),
        documents,
    };
}
