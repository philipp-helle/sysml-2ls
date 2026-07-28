/* eslint-disable @typescript-eslint/no-explicit-any */
import type { LangiumDocument } from "langium";
import { ast } from "../index.js";
import type { SysMLGraph, SysMLElement, SysMLRelationship, RelationshipKind } from "./types.js";

export function documentToGraph(doc: LangiumDocument<ast.Namespace>): SysMLGraph {
    const elements: SysMLElement[] = [];
    const relationships: SysMLRelationship[] = [];
    let relId = 0;

    const nextId = (): string => `rel-${relId++}`;

    for (const node of doc.astNodes) {
        // Skip structural glue nodes (Membership, Import, Specialization, etc.)
        // We want only "named" model elements that have their own identity
        if (!ast.isElement(node)) continue;
        if (ast.isMembership(node)) continue;
        if (ast.isImport(node)) continue;
        if (ast.isSpecialization(node)) continue;
        if (ast.isAnnotation(node)) continue;

        const meta = node.$meta;
        if (!meta) continue;

        const qualifiedName = (meta as any).qualifiedName as string | undefined;
        if (!qualifiedName) continue;

        // parentId: use the semantic owner's qualifiedName
        // owner() skips NonOwnerType (Membership) nodes to return the semantic parent
        const ownerMeta = (meta as any).owner?.();
        const ownerQN: string | undefined = ownerMeta?.qualifiedName;
        // empty-string ownerQN means the root namespace — treat as no parent
        const parentId = ownerQN && ownerQN !== qualifiedName ? ownerQN : null;

        // isAbstract: only meaningful for Type nodes (isAbstract is a getter on TypeMeta)
        const isAbstract = ast.isType(node) ? Boolean((node.$meta as any).isAbstract) : false;

        // doc comment: first documentation annotation body
        const docText: string | null =
            ((meta as any).documentation?.[0]?.body as string | undefined) ?? null;

        // Flat properties map: extract well-known feature literal values
        const properties: Record<string, string | number | boolean | null> = {};
        if (ast.isFeature(node)) {
            // value is FeatureValueMeta; element() returns ExpressionMeta; ast() returns the AST expr node
            const val = (node.$meta as any).value?.element?.()?.ast?.();
            if (val) {
                if (ast.isLiteralString(val)) properties["value"] = val.literal;
                else if (ast.isLiteralNumber(val)) properties["value"] = val.literal;
                else if (ast.isLiteralBoolean(val)) properties["value"] = val.literal;
            }
        }

        // Extract view-specific directives from source text (parity with old regex parser)
        const bodyText = node.$cstNode?.text ?? "";
        const renderMatch = /render\s+as\s+(\w+)/i.exec(bodyText);
        if (renderMatch) properties["render"] = `as${renderMatch[1]}`;

        const exposeMatches: string[] = [];
        for (const m of bodyText.matchAll(/expose\s+([\w:.*]+)/g)) {
            exposeMatches.push(m[1]);
        }
        if (exposeMatches.length > 0) properties["expose"] = exposeMatches.join(",");

        const filterMatch = /filter\s+@([\w:]+)/i.exec(bodyText);
        if (filterMatch) properties["filter"] = filterMatch[1];

        elements.push({
            id: qualifiedName,
            kind: node.$type,
            // Fall back to the last QN segment before using the type string as name,
            // so inherited/unnamed features show "weight" not "AttributeUsage".
            name: (meta as any).declaredName ?? qualifiedName.split("::").pop() ?? node.$type,
            qualifiedName,
            parentId,
            isAbstract,
            isLibraryElement: Boolean((meta as any).isStandardElement),
            properties,
            doc: docText,
        });

        // ── Relationships ──────────────────────────────────────────────────

        // 1. Specializations: subclassification, subsetting, redefinition
        //    heritage is a getter returning readonly InheritanceMeta[]
        if (ast.isType(node)) {
            const typeMeta = node.$meta as any;
            const heritage: any[] = typeMeta.heritage ?? [];
            for (const h of heritage) {
                // element() returns the target TypeMeta (the supertype)
                const targetMeta = h.element?.();
                const targetQN: string | undefined = targetMeta?.qualifiedName;
                if (!targetQN || targetQN === qualifiedName) continue;
                // nodeType() returns the AST type string e.g. "Subclassification", "Subsetting", "Redefinition"
                const nodeType: string = h.nodeType?.() ?? "";
                const kind: RelationshipKind =
                    nodeType === "Redefinition"
                        ? "redefinition"
                        : nodeType === "Subsetting"
                          ? "subsetting"
                          : "specialization";
                relationships.push({
                    id: nextId(),
                    kind,
                    sourceId: qualifiedName,
                    targetId: targetQN,
                    label: null,
                });
            }
        }

        // 2. Feature typings: the type a usage is typed by (e.g. part eng : Engine)
        //    allTypings() returns TypeMeta[] — each has qualifiedName
        if (ast.isFeature(node)) {
            const featureMeta = node.$meta as any;
            const typings: any[] = featureMeta.allTypings?.() ?? [];
            for (const typing of typings) {
                const targetQN: string | undefined = typing?.qualifiedName;
                if (!targetQN || targetQN === qualifiedName) continue;
                relationships.push({
                    id: nextId(),
                    kind: "featureTyping",
                    sourceId: qualifiedName,
                    targetId: targetQN,
                    label: null,
                });
            }
        }

        // 3. Connections (connect X to Y / interface wires)
        //    ConnectorMeta.relatedFeatures() returns (FeatureMeta | undefined)[]
        //    These are the features at the two ends of the connector
        //    Guard: isConnectionUsage uses reflection.isInstance (subtype check), so
        //    AllocationUsage nodes would also satisfy it, causing a spurious
        //    "connection" relationship alongside the correct "allocation" one.
        //    Exclude AllocationUsage explicitly. InterfaceUsage is intentionally
        //    included here — it extends ConnectionUsage and should emit "connection".
        if (
            (ast.isConnectionUsage(node) &&
                !ast.isAllocationUsage(node)) ||
            ast.isBindingConnectorAsUsage(node)
        ) {
            const connMeta = node.$meta as any;
            const related: any[] = connMeta.relatedFeatures?.() ?? [];
            let srcQN: string | undefined = related[0]?.qualifiedName;
            let tgtQN: string | undefined = related[1]?.qualifiedName;

            // Fallback for InterfaceUsage: relatedFeatures() may return [] when
            // the connector-end references aren't resolved (e.g. no stdlib, or
            // Langium resolves interface ends from the typed interface instead of
            // the explicit connect clause). Parse the 'connect X to Y' from CST text.
            if ((!srcQN || !tgtQN) && ast.isInterfaceUsage(node) && ownerQN) {
                const connectSrcMatch = /connect\s+([\w]+(?:\.[\w]+)*)\s+to/i.exec(bodyText);
                const connectTgtMatch = /\bto\s+([\w]+(?:\.[\w]+)*)/i.exec(bodyText);
                if (connectSrcMatch && connectTgtMatch) {
                    // Convert dot-notation path (e.g. "battery.powerOut") to qualified name
                    // by joining with "::" and prepending the owner's qualified name.
                    const toQN = (path: string): string =>
                        `${ownerQN}::${path.replace(/\./g, "::")}`;
                    srcQN = toQN(connectSrcMatch[1]);
                    tgtQN = toQN(connectTgtMatch[1]);
                }
            }

            if (srcQN && tgtQN) {
                relationships.push({
                    id: nextId(),
                    kind: ast.isBindingConnectorAsUsage(node) ? "binding" : "connection",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label: (meta as any).declaredName ?? null,
                });
            }
        }

        // 4. Dependency relationships
        //    DependencyMeta: source() = first client, element() = first supplier
        //    Fallback: use raw AST client/supplier references if meta API returns undefined
        if (ast.isDependency(node)) {
            const depMeta = node.$meta as any;
            let srcQN: string | undefined = depMeta.source?.()?.qualifiedName;
            let tgtQN: string | undefined = depMeta.element?.()?.qualifiedName;

            // Raw AST fallback:
            // KerML grammar: client+=ElementReference where ElementReference
            // uses QualifiedReferenceChain: parts+=[Element:Name] ('::' parts+=...)*
            // So client[0].parts[0].ref is the first referenced element.
            if (!srcQN || !tgtQN) {
                const rawNode = node as any;
                srcQN = srcQN ?? rawNode.client?.[0]?.parts?.[0]?.ref?.$meta?.qualifiedName;
                tgtQN = tgtQN ?? rawNode.supplier?.[0]?.parts?.[0]?.ref?.$meta?.qualifiedName;
            }
            // Multi-segment qualified names: walk all parts[] to resolve full path
            if (!srcQN || !tgtQN) {
                const rawNode = node as any;
                const resolveParts = (elRef: any): string | undefined => {
                    const parts: any[] = elRef?.parts ?? [];
                    if (parts.length === 0) return undefined;
                    // Last part ref has the most-specific qualifiedName
                    const lastPart = parts[parts.length - 1];
                    return lastPart?.ref?.$meta?.qualifiedName;
                };
                srcQN = srcQN ?? resolveParts(rawNode.client?.[0]);
                tgtQN = tgtQN ?? resolveParts(rawNode.supplier?.[0]);
            }

            if (srcQN && tgtQN) {
                relationships.push({
                    id: nextId(),
                    kind: "dependency",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label: (meta as any).declaredName ?? null,
                });
            }
        }

        // 5. Allocations (AllocationUsage also extends ConnectionUsage, so
        //    relatedFeatures() works the same way)
        if (ast.isAllocationUsage(node)) {
            const connMeta = node.$meta as any;
            const related: any[] = connMeta.relatedFeatures?.() ?? [];
            const srcQN: string | undefined = related[0]?.qualifiedName;
            const tgtQN: string | undefined = related[1]?.qualifiedName;
            if (srcQN && tgtQN) {
                relationships.push({
                    id: nextId(),
                    kind: "allocation",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label: null,
                });
            }
        }

        // 6. Requirement satisfaction
        if (ast.isSatisfyRequirementUsage(node)) {
            const connMeta = node.$meta as any;
            const related: any[] = connMeta.relatedFeatures?.() ?? [];
            const srcQN: string | undefined = related[0]?.qualifiedName;
            const tgtQN: string | undefined = related[1]?.qualifiedName;
            if (srcQN && tgtQN) {
                relationships.push({
                    id: nextId(),
                    kind: "satisfy",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label: null,
                });
            }
        }
    }

    return { elements, relationships };
}
