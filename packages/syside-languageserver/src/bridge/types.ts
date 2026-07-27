export type RelationshipKind =
  | "specialization"
  | "subsetting"
  | "redefinition"
  | "featureTyping"
  | "dependency"
  | "connection"
  | "allocation"
  | "satisfy"
  | "verify"
  | "binding";

export interface SysMLElement {
  id: string;           // stable qualified name: "VehicleModel::Engine"
  kind: string;         // Langium $type: "PartDefinition", "PortUsage", etc.
  name: string;         // declared short name: "Engine"
  qualifiedName: string;
  parentId: string | null;
  isAbstract: boolean;
  isLibraryElement: boolean;
  properties: Record<string, string | number | boolean | null>;
  doc: string | null;
}

export interface SysMLRelationship {
  id: string;
  kind: RelationshipKind;
  sourceId: string;
  targetId: string;
  label: string | null;
}

export interface SysMLGraph {
  elements: SysMLElement[];
  relationships: SysMLRelationship[];
}
