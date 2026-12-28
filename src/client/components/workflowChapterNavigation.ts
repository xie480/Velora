import type { Blueprint, WorkflowEntity } from "../../shared/workflow";

/** The stage landing page is a UI entry; null continues to mean the stage's default selection. */
// ':' is excluded from persisted entity IDs, so an imported object cannot collide with this UI entry.
export const CHAPTER_STRUCTURE_SELECTION = "__ui:chapter-structure";

export function persistedChapterSelection(id: string | null): string | null {
  return id === CHAPTER_STRUCTURE_SELECTION ? null : id;
}

export function buildChapterOutline(blueprint: Blueprint): Array<{ id: string; name: string; entity?: WorkflowEntity; group?: string }> {
  return [
    { id: CHAPTER_STRUCTURE_SELECTION, name: "卷与章节结构" },
    ...[...blueprint.volumes, ...blueprint.chapters].map((entity) => ({
      id: entity.id, name: entity.name, entity,
      ...(entity.kind === "chapter" ? { group: blueprint.volumes.find((volume) => volume.id === entity.parentId)?.name } : {}),
    })),
  ];
}
