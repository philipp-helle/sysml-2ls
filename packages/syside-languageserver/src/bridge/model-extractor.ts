/* eslint-disable @typescript-eslint/no-explicit-any */
import type { LangiumDocument } from "langium";
import { ast } from "../index.js";
import type { SysMLGraph, SysMLElement, SysMLRelationship, RelationshipKind } from "./types.js";

export function documentToGraph(doc: LangiumDocument<ast.Namespace>): SysMLGraph {
    const elements: SysMLElement[] = [];
    const relationships: SysMLRelationship[] = [];
    let relId = 0;

    const nextId = (): string => `rel-${relId++}`;

    // lastStateByParent: tracks the most recently seen StateUsage/ExhibitStateUsage
    // within each parent state body, used to infer the implicit source of shorthand
    // transitions (accept X then Y without a 'first' clause).
    const lastStateByParent = new Map<string, string>(); // parentQN → last seen state QN

    // Temporary debug: log all unique $type values that contain flow/bind/connect keywords.
    // This reveals the actual runtime $type names for activity flow/binding elements.
    const _debugSeenTypes = new Set<string>();
    for (const n of doc.astNodes) {
        const t = (n as any).$type ?? "";
        if (!_debugSeenTypes.has(t) && (t.toLowerCase().includes("flow") || t.toLowerCase().includes("bind") || t.toLowerCase().includes("connect"))) {
            _debugSeenTypes.add(t);
            console.log("[bridge debug] flow/bind/connect $type:", t, "| qn:", (n.$meta as any)?.qualifiedName ?? "(none)");
        }
    }

    for (const node of doc.astNodes) {
        // ── Dependency relationships extracted EARLY ───────────────────────
        // Dependency nodes may have no declared name (e.g. `dependency Battery to Engine`)
        // and therefore have no qualifiedName, which causes the guard below to skip them.
        // Extract dependency relationships here, before the qualifiedName guard.
        if (ast.isDependency(node)) {
            const depMeta = (node as any).$meta as any;
            const rawNode = node as any;

            // Try meta API first
            let srcQN: string | undefined = depMeta?.source?.()?.qualifiedName;
            let tgtQN: string | undefined = depMeta?.element?.()?.qualifiedName;

            // Fallback: KerML grammar puts ElementReference in client[]/supplier[]
            // ElementReference uses QualifiedReferenceChain: parts+=[Element:Name]*
            const resolveRef = (elRef: any): string | undefined => {
                if (!elRef?.parts?.length) return undefined;
                // Last part has the most-specific resolved element
                return elRef.parts[elRef.parts.length - 1]?.ref?.$meta?.qualifiedName;
            };
            srcQN = srcQN ?? resolveRef(rawNode.client?.[0]);
            tgtQN = tgtQN ?? resolveRef(rawNode.supplier?.[0]);

            if (srcQN && tgtQN) {
                // Extract #keyword prefixes from CST text (e.g. "#refinement dependency ...")
                // and combine with declared name for the edge label.
                const depText = (node as any).$cstNode?.text ?? "";
                const prefixMatches = depText.match(/#(\w+)/g) ?? [];
                const prefixParts = prefixMatches.map((m: string) => m.slice(1)); // strip #
                const declaredName = depMeta?.declaredName as string | undefined;
                const parts = [...prefixParts, declaredName].filter(Boolean);
                const label = parts.length > 0 ? parts.join(" ") : null;

                relationships.push({
                    id: nextId(),
                    kind: "dependency",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label,
                });
            }
            // Continue to add named Dependencies as elements too (handled below),
            // but unnamed ones will be filtered out by the qualifiedName guard.
        }

        // Skip structural glue nodes (Membership, Import, Specialization, etc.)
        // We want only "named" model elements that have their own identity
        if (!ast.isElement(node)) continue;
        if (ast.isMembership(node)) continue;
        if (ast.isImport(node)) continue;
        if (ast.isSpecialization(node)) continue;
        if (ast.isAnnotation(node)) continue;

        // Skip elements owned by TransitionFeatureMembership — these are internal
        // components of TransitionUsage (e.g. 'accepter': AcceptActionUsage for the
        // trigger, 'effect': SendActionUsage for the effect, 'guard' expression).
        // They have qualified names but are not meaningful diagram elements.
        if ((node as any).$container?.$type === "TransitionFeatureMembership") continue;

        // ── Succession (control flow between actions) ─────────────────────────
        // SuccessionAsUsage nodes are often anonymous (no qualifiedName) so
        // we extract their relationships before the qualifiedName guard.
        if (ast.isSuccessionAsUsage(node)) {
            const connMeta = (node as any).$meta as any;
            const related: any[] = connMeta.relatedFeatures?.() ?? [];
            let srcQN: string | undefined = related[0]?.qualifiedName;
            let tgtQN: string | undefined = related[1]?.qualifiedName;

            if (!srcQN || !tgtQN) {
                const text = (node as any).$cstNode?.text ?? "";
                const ownerQN_ = (node as any).$meta?.owner?.()?.qualifiedName as string | undefined;

                // "first 'name with spaces'" or "first plainName"
                const firstQuoted = /\bfirst\s+(?:'([^']+)'|"([^"]+)")/i.exec(text);
                const firstSimple = /\bfirst\s+([\w]+(?:\.[\w]+)*)/i.exec(text);
                const firstName = (firstQuoted?.[1] ?? firstQuoted?.[2] ?? firstSimple?.[1] ?? "").trim();

                // "then include 'X'", "then use case 'X'", "then 'name with spaces'", or "then plainName"
                const thenComplex = /\bthen\s+(?:include|perform|use\s+case)\s+(?:'([^']+)'|"([^"]+)"|([\w][\w\s]*))/i.exec(text);
                const thenQuoted = /\bthen\s+(?:'([^']+)'|"([^"]+)")/i.exec(text);
                const thenSimple = /\bthen\s+([\w]+(?:\.[\w]+)*)/i.exec(text);
                const thenName = (
                    thenComplex?.[1] ?? thenComplex?.[2] ?? thenComplex?.[3]?.trim() ??
                    thenQuoted?.[1] ?? thenQuoted?.[2] ??
                    thenSimple?.[1] ?? ""
                ).trim();

                if (ownerQN_ && thenName) {
                    if (firstName) srcQN = `${ownerQN_}::${firstName}`;
                    tgtQN = `${ownerQN_}::${thenName}`;
                }

                // Inside state bodies, if still no srcQN, try previous sibling state
                if ((!srcQN || srcQN.includes("::earlierOccurrence")) && tgtQN && ownerQN_) {
                    const siblingState = lastStateByParent.get(ownerQN_);
                    if (siblingState && siblingState !== tgtQN) srcQN = siblingState;
                }

                // Synthesize InitialNodeUsage for the built-in 'start' snapshot
                // (`first start then X` is the activity-diagram equivalent of `entry; then X`).
                // If no element exists for ownerQN_::start, replace it with a synthetic initial node.
                if (srcQN && firstName === "start" && !elements.find(e => e.id === srcQN)) {
                    const initId = `${ownerQN_}::__initial__`;
                    if (!elements.find(e => e.id === initId)) {
                        elements.push({
                            id: initId, kind: "InitialNodeUsage", name: "__initial__",
                            qualifiedName: initId, parentId: ownerQN_ ?? null,
                            isAbstract: false, isLibraryElement: false,
                            properties: {} as Record<string, string|number|boolean|null>, doc: null,
                        });
                    }
                    srcQN = initId;
                }

                // Synthesize AcceptDoneActionUsage for the built-in 'done' snapshot
                // (`then done` marks the end of an activity).
                if (tgtQN && thenName === "done" && !elements.find(e => e.id === tgtQN)) {
                    const finalId = `${ownerQN_}::__final__`;
                    if (!elements.find(e => e.id === finalId)) {
                        elements.push({
                            id: finalId, kind: "AcceptDoneActionUsage", name: "__final__",
                            qualifiedName: finalId, parentId: ownerQN_ ?? null,
                            isAbstract: false, isLibraryElement: false,
                            properties: {} as Record<string, string|number|boolean|null>, doc: null,
                        });
                    }
                    tgtQN = finalId;
                }
            }

            if (srcQN && tgtQN) {
                const text = (node as any).$cstNode?.text ?? "";
                const guardMatch = /\bif\s+([^\n;{]+?)(?=\s+then\b|\s*;)/i.exec(text);
                relationships.push({
                    id: nextId(),
                    kind: "succession",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label: guardMatch?.[1]?.trim() ?? null,
                });
            }
        }

        // ── IncludeUseCaseUsage (use case include relationships) ──────────────
        // `include 'enter vehicle'` creates an IncludeUseCaseUsage. In Langium,
        // Langium names the include feature after the referenced use case (its
        // declaredName = the referenced use case name). The owning use case and the
        // referenced use case are siblings in the same package. allTypings() returns
        // the SysML stdlib UseCase, not the user use case — use declaredName instead.
        if (ast.isIncludeUseCaseUsage(node)) {
            const incMeta = (node as any).$meta as any;
            const ownerQN_ = incMeta?.owner?.()?.qualifiedName as string | undefined;
            if (!ownerQN_) {
                // skip — no owner
            } else {
                const declaredName: string | undefined = incMeta?.declaredName;
                let includedQN: string | undefined;

                if (declaredName && ownerQN_.includes("::")) {
                    // Build sibling path: strip last segment (the use case name) to get package prefix
                    const pkgPrefix = ownerQN_.split("::").slice(0, -1).join("::");
                    includedQN = `${pkgPrefix}::${declaredName}`;
                }

                // CST fallback: parse "include 'name'" or "include name"
                if (!includedQN) {
                    const text = (node as any).$cstNode?.text ?? "";
                    const m = /\binclude\s+(?:'([^']+)'|(\w[\w\s]*))/i.exec(text);
                    const refName = (m?.[1] ?? m?.[2] ?? "").trim();
                    if (refName && ownerQN_.includes("::")) {
                        const pkgPrefix = ownerQN_.split("::").slice(0, -1).join("::");
                        includedQN = `${pkgPrefix}::${refName}`;
                    }
                }

                if (includedQN && includedQN !== ownerQN_) {
                    relationships.push({
                        id: nextId(),
                        kind: "dependency",
                        sourceId: ownerQN_,
                        targetId: includedQN,
                        label: "include",
                    });
                }
            }
        }

        // ── Transitions (state machine edges) ─────────────────────────────────
        // TransitionUsage nodes may be anonymous. Extract transition rels here for
        // ALL transitions — named ones also get element extraction below.
        // Handles: explicit "first X then Y", shorthand "accept T then Y" (implicit
        // source = previous sibling state), and entry "then Y" (synthesized initial).
        if (ast.isTransitionUsage(node)) {
            const text = (node as any).$cstNode?.text ?? "";
            const ownerQN_ = (node as any).$meta?.owner?.()?.qualifiedName as string | undefined;
            if (ownerQN_) {
                // Both first and then support quoted names like 'State Name'
                const firstRe = /\bfirst\s+(?:'([^']+)'|"([^"]+)"|([\w]+(?:\.[\w]+)*))/i;
                const thenRe  = /\bthen\s+(?:'([^']+)'|"([^"]+)"|([\w]+(?:\.[\w]+)*))/i;
                const firstM  = firstRe.exec(text);
                const thenM   = thenRe.exec(text);
                const firstName = (firstM?.[1] ?? firstM?.[2] ?? firstM?.[3] ?? "").trim();
                const thenName  = (thenM?.[1]  ?? thenM?.[2]  ?? thenM?.[3]  ?? "").trim();

                if (thenName) {
                    const toQN = (name: string) => `${ownerQN_}::${name}`;
                    let srcQN: string | undefined = firstName ? toQN(firstName) : undefined;

                    // Shorthand: no 'first' clause → source = previous sibling state
                    if (!srcQN) srcQN = lastStateByParent.get(ownerQN_);

                    // Entry shorthand: no prior sibling state either → synthesize initial node
                    if (!srcQN) {
                        const initId = `${ownerQN_}::<initial>`;
                        if (!elements.find(e => e.id === initId)) {
                            elements.push({
                                id: initId, kind: "InitialNodeUsage", name: "<initial>",
                                qualifiedName: initId, parentId: ownerQN_,
                                isAbstract: false, isLibraryElement: false,
                                properties: {} as Record<string, string|number|boolean|null>,
                                doc: null,
                            });
                        }
                        srcQN = initId;
                    }

                    const tgtQN = toQN(thenName);
                    relationships.push({
                        id: nextId(),
                        kind: "transition",
                        sourceId: srcQN,
                        targetId: tgtQN,
                        label: null,
                    });
                }
            }
        }

        // ── Anonymous flow connections and binding connectors ─────────────────
        // FlowConnectionUsage and BindingConnectorAsUsage inside action bodies are
        // often anonymous (no qualifiedName), so they are filtered out by the guard
        // below before the connection handler (lines 450-533) can run.
        // Handle them here — same logic as the post-guard connection handler but
        // using ownerQN_ and cstText_ sourced before the guard.
        // Named connection/binding elements (with qualifiedName) are handled in the
        // post-guard section and skipped here to avoid duplicate relationships.
        // Use $type for FlowConnectionUsage/FlowUsage because they do NOT inherit from
        // ConnectionUsage in the sysml-2ls type hierarchy, so ast.isConnectionUsage()
        // returns false for them. Direct $type check covers all flow element variants.
        const nodeType__: string = (node as any).$type ?? "";
        const isFlowOrBinding__ =
            (ast.isConnectionUsage(node) && !ast.isAllocationUsage(node)) ||
            ast.isBindingConnectorAsUsage(node) ||
            nodeType__ === "FlowConnectionUsage" ||
            nodeType__ === "FlowUsage" ||
            nodeType__ === "SuccessionFlowConnectionUsage" ||
            nodeType__ === "SuccessionFlowUsage";
        if (
            isFlowOrBinding__ &&
            !(node.$meta as any)?.qualifiedName  // anonymous only — named handled below
        ) {
            const connMeta_ = (node.$meta as any);
            const ownerQN_ = connMeta_?.owner?.()?.qualifiedName as string | undefined;
            const cstText_ = (node as any).$cstNode?.text ?? "";

            const related_: any[] = connMeta_?.relatedFeatures?.() ?? [];
            let srcQN_: string | undefined = related_[0]?.qualifiedName;
            let tgtQN_: string | undefined = related_[1]?.qualifiedName;

            // Binding fallback: 'bind X.p = Y.p' or 'bind X.p = p'
            if ((!srcQN_ || !tgtQN_) && ast.isBindingConnectorAsUsage(node) && ownerQN_) {
                const NAME_ = "(?:'([^']+)'|(\\w+))";
                const ATTR_ = `${NAME_}(?:\\.(\\w+))?`;
                const bm_ = new RegExp(`\\bbind\\s+${ATTR_}\\s*=\\s*${ATTR_}`, "i").exec(cstText_);
                if (bm_) {
                    const path_ = (q: string|undefined, p: string|undefined, a: string|undefined) =>
                        ownerQN_ + "::" + (q ?? p ?? "") + (a ? "::" + a : "");
                    srcQN_ = path_(bm_[1], bm_[2], bm_[3]);
                    tgtQN_ = path_(bm_[4], bm_[5], bm_[6]);
                }
            }

            // Flow fallback: 'flow X.p to Y.p' (with or without flow keyword)
            if ((!srcQN_ || !tgtQN_) && ownerQN_) {
                const N2_ = "(?:'([^']+)'|(\\w[\\w\\s]*))";
                const flowA_ = new RegExp(`\\bflow\\s+${N2_}\\.(\\w+)\\s+to\\s+${N2_}\\.(\\w+)`, "i");
                const flowB_ = new RegExp(`(?:'([^']+)'|(\\w+))\\.(\\w+)\\s+to\\s+(?:'([^']+)'|(\\w+))\\.(\\w+)`, "i");
                const fm_ = flowA_.exec(cstText_) ?? flowB_.exec(cstText_);
                if (fm_) {
                    const isA_ = flowA_.exec(cstText_) !== null;
                    if (isA_) {
                        srcQN_ = `${ownerQN_}::${fm_[1] ?? fm_[2]?.trim()}::${fm_[3]}`;
                        tgtQN_ = `${ownerQN_}::${fm_[4] ?? fm_[5]?.trim()}::${fm_[6]}`;
                    } else {
                        srcQN_ = `${ownerQN_}::${fm_[1] ?? fm_[2]}::${fm_[3]}`;
                        tgtQN_ = `${ownerQN_}::${fm_[4] ?? fm_[5]}::${fm_[6]}`;
                    }
                }
            }

            if (srcQN_ && tgtQN_) {
                const nodeType_: string = (node as any).$type ?? "";
                const isFlow_ = nodeType_ === "FlowUsage" || nodeType_ === "SuccessionFlowUsage"
                    || nodeType_ === "FlowConnectionUsage" || nodeType_ === "SuccessionFlowConnectionUsage";
                relationships.push({
                    id: nextId(),
                    kind: ast.isBindingConnectorAsUsage(node)
                        ? "binding"
                        : isFlow_ ? "flow" : "connection",
                    sourceId: srcQN_,
                    targetId: tgtQN_,
                    label: null,
                });
            }
        }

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
            // Try meta API first: FeatureValueMeta → element() → ExpressionMeta → ast()
            let val = (node.$meta as any).value?.element?.()?.ast?.();
            // Fallback 1: raw AST — KerML grammar: Feature.value=FeatureValue, FeatureValue.target=OwnedExpression
            if (!val) val = (node as any).value?.target;
            if (val) {
                if (ast.isLiteralString(val)) properties["value"] = val.literal;
                else if (ast.isLiteralNumber(val)) properties["value"] = val.literal;
                else if (ast.isLiteralBoolean(val)) properties["value"] = val.literal;
            }
            // Fallback 2: parse CST header for default value expressions.
            // Only look at the text BEFORE the first '{' so nested child body values
            // (e.g. the 500[kg] inside battery's block) don't pollute parent elements.
            // Handles: = 5, = 500[kg], = 800[V], := "text", = true/false
            if (!("value" in properties)) {
                const fullText = (node as any).$cstNode?.text ?? "";
                // Strip everything from the first '{' onwards (body)
                const headerText = fullText.split("{")[0];
                const strMatch  = /=\s*"([^"]*)"/.exec(headerText);
                const boolMatch = /=\s*(true|false)\b/.exec(headerText);
                // Measurement expression: = 500[kg]  or  = 100[kW]  or  = 5
                const measMatch = /=\s*(-?\d+(?:\.\d+)?)\s*(?:\[([^\]]*)\])?/.exec(headerText);
                if (strMatch) {
                    properties["value"] = strMatch[1];
                } else if (boolMatch) {
                    properties["value"] = boolMatch[1] === "true";
                } else if (measMatch) {
                    const num = Number(measMatch[1]);
                    const unit = measMatch[2]?.trim();
                    properties["value"] = unit ? `${num} ${unit}` : num;
                }
            }
        }

        // Extract view-specific directives from source text.
        // SysML 2 syntax: "render asTable;" or "render asInterconnectionDiagram;"
        // The "as" and the keyword are concatenated — no space between them.
        const bodyText = node.$cstNode?.text ?? "";
        const renderMatch = /render\s+(as\w+)/i.exec(bodyText);
        if (renderMatch) properties["render"] = renderMatch[1]; // e.g. "asTable"

        const exposeMatches: string[] = [];
        for (const m of bodyText.matchAll(/expose\s+([\w:.*]+)/g)) {
            exposeMatches.push(m[1]);
        }
        if (exposeMatches.length > 0) properties["expose"] = exposeMatches.join(",");

        const filterMatch = /filter\s+@([\w:]+)/i.exec(bodyText);
        if (filterMatch) properties["filter"] = filterMatch[1];

        // Stamp isParallel for parallel state usages
        if (node.$type === "StateUsage") {
            const headerText = bodyText.split("{")[0];
            if (/\bparallel\b/i.test(headerText)) {
                (properties as any)["isParallel"] = true;
            }
        }

        // Store raw CST text for geometry post-processing (removed before returning)
        if (bodyText) (properties as any)["__cstText__"] = bodyText;

        // For ViewUsage: record explicit ':> ParentName' from header so we can
        // propagate the render property even when Langium's heritage API doesn't
        // include the relationship (it only surfaces stdlib parents, not user-defined ones).
        if (node.$type === "ViewUsage" && !properties["render"]) {
            const headerText = bodyText.split("{")[0];
            const superViews: string[] = [];
            const superRe = /:>\s*(?:'([^']+)'|(\w[\w\s]*))/g;
            let sm: RegExpExecArray | null;
            while ((sm = superRe.exec(headerText)) !== null) {
                const name = (sm[1] ?? sm[2] ?? "").trim();
                if (name) superViews.push(name);
            }
            if (superViews.length > 0) {
                (properties as any)["__superViews__"] = superViews;
            }
        }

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

        // Track last-seen state within its parent for shorthand transition inference
        if (ast.isStateUsage(node) || ast.isExhibitStateUsage(node)) {
            const ownerMeta_ = (meta as any).owner?.();
            const pQN = ownerMeta_?.qualifiedName as string | undefined;
            if (pQN && qualifiedName && pQN !== qualifiedName) {
                lastStateByParent.set(pQN, qualifiedName);
            }
        }

        // Enrich TransitionUsage elements with guard/trigger/effect from CST text
        if (ast.isTransitionUsage(node)) {
            const lastEl = elements[elements.length - 1];
            // Guard: "if condition"
            const guardMatch = /\bif\s+([^\n;{]+?)(?=\s+(?:then|accept|do)\b|\s*;)/i.exec(bodyText);
            // Trigger: "accept 'Quoted Signal'" or "accept Signal"
            const acceptMatch = /\baccept\s+(?:'([^']+)'|"([^"]+)"|([\w:]+))/i.exec(bodyText);
            // Effect: "do actionName"
            const doMatch = /\bdo\s+([\w:]+(?:\.[\w:]+)*)/i.exec(bodyText);
            const trigger = acceptMatch ? (acceptMatch[1] ?? acceptMatch[2] ?? acceptMatch[3] ?? "").trim() : undefined;
            if (guardMatch) (lastEl.properties as any)["guard"]   = guardMatch[1].trim();
            if (trigger)    (lastEl.properties as any)["trigger"] = trigger;
            if (doMatch)    (lastEl.properties as any)["effect"]  = doMatch[1];
        }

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
        //    FlowConnectionUsage/FlowUsage do NOT inherit from ConnectionUsage in the
        //    sysml-2ls type hierarchy, so we also check $type directly for those.
        const nodeTypePost_: string = (node as any).$type ?? "";
        if (
            (ast.isConnectionUsage(node) &&
                !ast.isAllocationUsage(node)) ||
            ast.isBindingConnectorAsUsage(node) ||
            nodeTypePost_ === "FlowConnectionUsage" ||
            nodeTypePost_ === "FlowUsage" ||
            nodeTypePost_ === "SuccessionFlowConnectionUsage" ||
            nodeTypePost_ === "SuccessionFlowUsage"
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

            // Fallback for BindingConnectorAsUsage.
            // Handles quoted action names: bind 'generate torque'.fuelCmd = fuelCmd
            // Also handles plain: bind eng.power = carPower
            if ((!srcQN || !tgtQN) && ast.isBindingConnectorAsUsage(node) && ownerQN) {
                const NAME = "(?:'([^']+)'|(\\w+))";
                const ATTR = `${NAME}(?:\\.(\\w+))?`;
                const bindRe = new RegExp(`\\bbind\\s+${ATTR}\\s*=\\s*${ATTR}`, "i");
                const bm = bindRe.exec(bodyText);
                if (bm) {
                    const path = (quoted: string|undefined, plain: string|undefined, attr: string|undefined) =>
                        ownerQN + "::" + (quoted ?? plain ?? "") + (attr ? "::" + attr : "");
                    srcQN = path(bm[1], bm[2], bm[3]);
                    tgtQN = path(bm[4], bm[5], bm[6]);
                }
            }

            // CST fallback for FlowUsage / SuccessionFlowUsage.
            // The 'flow' keyword may be in the parent membership text, not the
            // FlowUsage node's own CST. Try two patterns:
            //   a) "flow 'X'.p to 'Y'.p"  (flow keyword present)
            //   b) "'X'.p to 'Y'.p" or "X.p to Y.p"  (no flow keyword — just paths)
            if ((!srcQN || !tgtQN) && ownerQN) {
                const NAME2 = "(?:'([^']+)'|(\\w[\\w\\s]*))";
                // Pattern a: with 'flow' keyword
                const flowA = new RegExp(`\\bflow\\s+${NAME2}\\.(\\w+)\\s+to\\s+${NAME2}\\.(\\w+)`, "i");
                // Pattern b: without keyword — two dotted paths separated by 'to'
                const flowB = new RegExp(`(?:'([^']+)'|(\\w+))\\.(\\w+)\\s+to\\s+(?:'([^']+)'|(\\w+))\\.(\\w+)`, "i");
                const fm = flowA.exec(bodyText) ?? flowB.exec(bodyText);
                if (fm) {
                    const isA = flowA.exec(bodyText) !== null;
                    if (isA) {
                        srcQN = `${ownerQN}::${fm[1] ?? fm[2]?.trim()}::${fm[3]}`;
                        tgtQN = `${ownerQN}::${fm[4] ?? fm[5]?.trim()}::${fm[6]}`;
                    } else {
                        srcQN = `${ownerQN}::${fm[1] ?? fm[2]}::${fm[3]}`;
                        tgtQN = `${ownerQN}::${fm[4] ?? fm[5]}::${fm[6]}`;
                    }
                }
            }

            if (srcQN && tgtQN) {
                // Emit 'flow' for FlowUsage/SuccessionFlowUsage so the frontend
                // can render them as dashed item-flow edges (distinct from connections).
                const nodeType: string = (node as any).$type ?? "";
                const isFlowKind = nodeType === "FlowUsage" || nodeType === "SuccessionFlowUsage"
                    || nodeType === "FlowConnectionUsage" || nodeType === "SuccessionFlowConnectionUsage";
                relationships.push({
                    id: nextId(),
                    kind: ast.isBindingConnectorAsUsage(node)
                        ? "binding"
                        : isFlowKind ? "flow" : "connection",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label: (meta as any).declaredName ?? null,
                });
            }
        }

        // 4. Dependency relationships are handled BEFORE qualifiedName guard (see above).
        //    Named dependencies that also appear as elements are still processed here
        //    for element extraction but relationship extraction is already done.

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

        // 6. Requirement satisfaction and verification
        if (ast.isSatisfyRequirementUsage(node)) {
            const connMeta = node.$meta as any;
            const related: any[] = connMeta.relatedFeatures?.() ?? [];
            let srcQN: string | undefined = related[0]?.qualifiedName;
            let tgtQN: string | undefined = related[1]?.qualifiedName;

            // CST fallback: "satisfy <requirementRef>" — owner is the satisfying subject
            if (!tgtQN && ownerQN) {
                const satisfyMatch = /\bsatisfy\s+([\w:]+)/i.exec(bodyText);
                if (satisfyMatch) {
                    srcQN = srcQN ?? ownerQN;
                    tgtQN = `${ownerQN}::${satisfyMatch[1]}`;
                }
            }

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

        // 7. Requirement verification (verify relationship — previously unimplemented)
        if ((node as any).$type === "VerifyRequirementUsage") {
            const connMeta = node.$meta as any;
            const related: any[] = connMeta.relatedFeatures?.() ?? [];
            let srcQN: string | undefined = related[0]?.qualifiedName;
            let tgtQN: string | undefined = related[1]?.qualifiedName;

            if (!tgtQN && ownerQN) {
                const verifyMatch = /\bverify\s+([\w:]+)/i.exec(bodyText);
                if (verifyMatch) {
                    srcQN = srcQN ?? ownerQN;
                    tgtQN = `${ownerQN}::${verifyMatch[1]}`;
                }
            }

            if (srcQN && tgtQN) {
                relationships.push({
                    id: nextId(),
                    kind: "verify",
                    sourceId: srcQN,
                    targetId: tgtQN,
                    label: null,
                });
            }
        }
    }

    // ── Feature direction: stamp properties.direction on all directional features ──
    // `direction` (in/out/inout) is a property on the Feature AST node itself, not
    // on the ParameterMembership that owns it. Walk all Feature nodes and stamp any
    // that have a non-empty direction. This enables activity diagrams to show
    // input/output pin squares on action node boundaries.
    for (const node of doc.astNodes) {
        if (!ast.isFeature(node)) continue;
        const direction = (node as any).direction as string | undefined;
        if (!direction || direction === "none" || direction === "") continue;
        const qn = (node as any).$meta?.qualifiedName as string | undefined;
        if (!qn) continue;
        const el = elements.find(e => e.id === qn);
        if (el) (el.properties as Record<string, unknown>)["direction"] = direction;
    }

    // ── ActorMembership: mark actor features with properties.isActor = true ─────
    // ActorMembership is a FeatureMembership (filtered by isMembership in the main
    // loop). Walk AST nodes to find them and stamp the owned element.
    // Try every known API path — the Langium meta API for memberships is not
    // fully consistent across versions.
    for (const node of doc.astNodes) {
        if ((node as any).$type !== "ActorMembership") continue;
        const m = node as any;
        const qn: string | undefined =
            m.$meta?.element?.()?.qualifiedName      // FeatureMembershipMeta.element()
            ?? m.$meta?.target?.()?.element?.()?.qualifiedName // via target chain
            ?? m.$meta?.target?.()?.qualifiedName    // target() directly
            ?? m.target?.ref?.$meta?.qualifiedName;  // raw AST ref
        if (!qn) continue;
        const el = elements.find(e => e.id === qn);
        if (el) (el.properties as Record<string, unknown>)["isActor"] = true;
    }

    // ── Entry/Do/Exit actions for StateUsage/StateDefinition ──────────────────
    // StateSubactionMembership is a FeatureMembership (filtered by isMembership in the
    // main loop). Walk AST nodes separately to collect them.
    const stateSubactions = new Map<string, { entry: string[]; do: string[]; exit: string[] }>();
    for (const node of doc.astNodes) {
        if ((node as any).$type !== "StateSubactionMembership") continue;
        const membership = node as any;
        const kind: string = membership.kind as string; // 'entry' | 'do' | 'exit'
        const ownerQN_ = membership.$meta?.owner?.()?.qualifiedName as string | undefined;
        if (!ownerQN_) continue;
        // The owned action's name/qualifiedName
        const targetEl = membership.$meta?.target?.()?.element?.();
        let actionLabel: string =
            (targetEl?.declaredName as string | undefined) ??
            (targetEl?.qualifiedName as string | undefined)?.split("::").pop() ??
            kind;

        // CST fallback: for `entry 'perform self test';` the owned feature is an
        // anonymous PerformActionUsage with no declared name — parse the quoted or
        // plain action reference from the membership's source text instead.
        if (!actionLabel || actionLabel === kind) {
            const cstText = (membership as any).$cstNode?.text ?? "";
            const refRe = /\b(?:entry|do|exit)\s+(?:'([^']+)'|"([^"]+)"|([\w]+(?:\s+[\w]+)*))/i;
            const m = refRe.exec(cstText);
            const parsed = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
            if (parsed) actionLabel = parsed;
        }
        if (!stateSubactions.has(ownerQN_)) {
            stateSubactions.set(ownerQN_, { entry: [], do: [], exit: [] });
        }
        const bucket = stateSubactions.get(ownerQN_)!;
        if (kind === "entry") bucket.entry.push(actionLabel);
        else if (kind === "do") bucket.do.push(actionLabel);
        else if (kind === "exit") bucket.exit.push(actionLabel);
    }
    for (const el of elements) {
        if (el.kind !== "StateUsage" && el.kind !== "StateDefinition" && el.kind !== "ExhibitStateUsage") continue;
        const sub = stateSubactions.get(el.id);
        if (!sub) continue;
        if (sub.entry.length > 0) (el.properties as Record<string, unknown>)["entryActions"] = sub.entry;
        if (sub.do.length > 0) (el.properties as Record<string, unknown>)["doActions"] = sub.do;
        if (sub.exit.length > 0) (el.properties as Record<string, unknown>)["exitActions"] = sub.exit;
    }

    // ── Spatial geometry post-processing ──────────────────────────────────
    // Detect the SysML spatial geometry pattern:
    //   part X :> subSpatialParts {
    //     item :>> shape : RightCircularCylinder { :>> radius = 5.05 [m]; :>> height = 42.10 [m]; }
    //     attribute :>> coordinateFrame { :>> transformation : TRS { :>> elements = (new Translation((0,0,Z)[source])); } }
    //   }
    // and write compact geometry JSON to the parent part's properties.

    const childrenOf = new Map<string, typeof elements>();
    for (const el of elements) {
        if (!el.parentId) continue;
        if (!childrenOf.has(el.parentId)) childrenOf.set(el.parentId, []);
        childrenOf.get(el.parentId)!.push(el);
    }

    const SHAPE_MAP: Record<string, string> = {
        RightCircularCylinder: "cylinder",
        RightCircularCone: "cone",
        Box: "box",
        Sphere: "sphere",
    };

    const toNum = (v: unknown): number | undefined => {
        const n = parseFloat(String(v ?? ""));
        return isNaN(n) ? undefined : n;
    };

    const dimOf = (kids: typeof elements, name: string): number | undefined =>
        toNum(kids.find(a => a.name === name)?.properties?.value);

    for (const el of elements) {
        // Only process ItemUsage elements named "shape"
        if (el.kind !== "ItemUsage" || el.name !== "shape") continue;
        const parentEl = elements.find(p => p.id === el.parentId);
        if (!parentEl) continue;

        // Shape type from featureTyping relationship
        const typingRel = relationships.find(
            r => r.kind === "featureTyping" && r.sourceId === el.id,
        );
        const rawType = typingRel?.targetId?.split("::").pop() ?? "";
        const shape = SHAPE_MAP[rawType] ?? rawType.toLowerCase();
        if (!shape) continue;

        // Dimension attributes from shape element's children
        const shapeKids = childrenOf.get(el.id) ?? [];
        const geo: Record<string, unknown> = {
            shape,
            radius: dimOf(shapeKids, "radius"),
            height: dimOf(shapeKids, "height"),
            width:  dimOf(shapeKids, "width"),
            length: dimOf(shapeKids, "length"),
        };

        // Remove undefined keys
        for (const k of Object.keys(geo)) {
            if (geo[k] === undefined) delete geo[k];
        }

        // Extract translation Z from coordinateFrame sibling's CST text.
        // Pattern: (new Translation( (X, Y, Z)[source] ))
        // We scan the CST text of all descendants of coordinateFrame for this pattern.
        const translationZRe = /Translation\s*\(\s*\(\s*[\d.+-]+\s*,\s*[\d.+-]+\s*,\s*([\d.+-]+)/;
        let posZ: number | undefined;

        const scanForZ = (parentId: string, depth: number): number | undefined => {
            if (depth > 6) return undefined;
            for (const kid of childrenOf.get(parentId) ?? []) {
                // Check CST text stored during walk
                const text = (kid.properties as any)["__cstText__"] as string | undefined;
                if (text) {
                    const m = translationZRe.exec(text);
                    if (m) return parseFloat(m[1]);
                }
                const found = scanForZ(kid.id, depth + 1);
                if (found !== undefined) return found;
            }
            return undefined;
        };

        for (const cf of childrenOf.get(parentEl.id) ?? []) {
            if (cf.name !== "coordinateFrame" && cf.name !== "datum") continue;
            posZ = scanForZ(cf.id, 0);
            if (posZ !== undefined) break;
        }

        if (posZ !== undefined) geo.position = [0, 0, posZ];

        (parentEl.properties as Record<string, unknown>)["geometry"] = JSON.stringify(geo);
    }

    // ── Propagate render directives from view definitions to view usages ──
    // Langium's heritage API for ViewUsage only surfaces stdlib parents (Views::views,
    // Views::View), NOT user-defined ViewDefinitions referenced with ':>'.
    // We captured those parent names during the walk via __superViews__ in the CST header.
    // Now resolve them by name and copy the render property.
    const resolveRenderChain = (el: SysMLElement, depth: number): string | undefined => {
        if (depth > 10) return undefined;
        const direct = (el.properties as any)["render"] as string | undefined;
        if (direct) return direct;
        const superViews = (el.properties as any)["__superViews__"] as string[] | undefined;
        if (!superViews) return undefined;
        for (const superName of superViews) {
            const superDef = elements.find(
                e => (e.id === superName || e.name === superName) &&
                     (e.kind === "ViewDefinition" || e.kind === "ViewUsage"),
            );
            if (superDef) {
                const found = resolveRenderChain(superDef, depth + 1);
                if (found) return found;
            }
        }
        return undefined;
    };

    for (const el of elements) {
        if (el.kind !== "ViewUsage") continue;
        if ((el.properties as any)["render"]) continue;
        const inherited = resolveRenderChain(el, 0);
        if (inherited) (el.properties as Record<string, unknown>)["render"] = inherited;
        // Clean up temp property
        delete (el.properties as any)["__superViews__"];
    }

    // Clean up internal scratch properties before returning
    for (const el of elements) {
        delete (el.properties as any)["__cstText__"];
        delete (el.properties as any)["__superViews__"];
    }

    // Deduplicate and filter internal elements before returning.
    // 1. Root-namespace anonyms (id starts with '::') — drop.
    // 2. Base KerML types that have no meaning in SysML diagrams — drop.
    //    These appear as parameters of named transitions (TransitionUsage owns
    //    earlierOccurrence/laterOccurrence/guard/trigger features) and would
    //    pollute the Interconnection and other views.
    // 3. Deduplicate by qualified name.
    const INTERNAL_KINDS = new Set([
        "Feature", "FeatureChildExpression", "FeatureChainExpression",
        "Expression", "BooleanExpression", "LiteralBoolean",
        "LiteralNumber", "LiteralString", "LiteralInfinity", "NullExpression",
        "InvocationExpression", "OperatorExpression", "SelectExpression",
        "CollectExpression", "IndexExpression", "MetadataAccessExpression",
        "TriggerInvocationExpression", "ConstructorExpression",
        "Step", "Behavior", "Interaction",
    ]);
    const seen = new Set<string>();
    const dedupedElements = elements.filter(el => {
        if (el.id.startsWith("::")) return false;          // root-namespace anonyms
        if (INTERNAL_KINDS.has(el.kind)) return false;     // base KerML internals
        if (seen.has(el.id)) return false;
        seen.add(el.id);
        return true;
    });

    return { elements: dedupedElements, relationships };
}
