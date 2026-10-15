/**
 * SQLite source of truth for independent script drafts and permanent version snapshots.
 * Every mutation uses compare-and-swap; a stale browser or model response cannot overwrite newer work.
 */
import { randomUUID } from "node:crypto";
import { sqlite } from "../db/index.js";
import { blueprintForExchange, blueprintSchema, MAX_IMPORT_BYTES, migrateBlueprint } from "../../shared/workflow.js";
import type { Blueprint, ScriptListResponse, StageId, VersionSnapshot, VersionSummary, WorkflowResponse } from "../../shared/workflow.js";
import { createBlueprint } from "../../shared/workflowEngine.js";

const workingId = "working";
const activeScriptKey = "workflow_active_script";
const legacyScriptId = "script-legacy";

export class WorkflowStoreError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 413 | 500 = 500,
    readonly errorCode: "REVISION_CONFLICT" | "WORKFLOW_CONSTRAINT" | "NOT_FOUND" | "PAYLOAD_TOO_LARGE" | "STORAGE_ERROR" = "STORAGE_ERROR",
  ) {
    super(message);
    this.name = "WorkflowStoreError";
  }
}

interface WorkingRow { revision: number; blueprintJson: string; updatedAt: number }
interface VersionRow {
  version: number;
  parentVersion: number | null;
  createdAt: number;
  description: string;
  userNote: string;
  finalized: number;
  blueprintJson?: string;
}
const versionColumns = "v.version, v.parent_version AS parentVersion, v.created_at AS createdAt, v.description, v.user_note AS userNote, v.finalized";

function parseStoredBlueprint(value: string): Blueprint {
  try {
    return blueprintSchema.parse(migrateBlueprint(JSON.parse(value)));
  } catch {
    throw new WorkflowStoreError("本地 Blueprint 数据无法读取，请保留数据库文件并检查日志。");
  }
}

function serializeBlueprint(blueprint: Blueprint): string {
  const validated = blueprintSchema.safeParse(blueprint);
  if (!validated.success) throw new WorkflowStoreError("Blueprint 数据未通过 Schema 校验，未覆盖本地数据。");
  const json = JSON.stringify(blueprintForExchange(validated.data));
  if (Buffer.byteLength(json, "utf8") > MAX_IMPORT_BYTES) {
    throw new WorkflowStoreError("Blueprint 超过 5 MiB 保存限制，请缩减内容后重试。", 413, "PAYLOAD_TOO_LARGE");
  }
  return json;
}

function publicVersion(row: VersionRow): VersionSummary {
  return {
    version: row.version,
    parentVersion: row.parentVersion,
    createdAt: new Date(row.createdAt).toISOString(),
    description: row.description,
    userNote: row.userNote,
    finalized: row.finalized === 1,
  };
}

/** Lazily initialize fresh installs and older fixtures without rewriting an existing working row. */
export function getWorkingBlueprint(): { blueprint: Blueprint; revision: number; activeScriptId: string } {
  let row = sqlite.prepare("SELECT revision, blueprint_json AS blueprintJson, updated_at AS updatedAt FROM workflow_working WHERE id = ?").get(workingId) as WorkingRow | undefined;
  if (!row) {
    const active = sqlite.prepare("SELECT s.blueprint_json AS blueprintJson FROM workflow_scripts s JOIN app_meta m ON m.value = s.id WHERE m.key = ?").get(activeScriptKey) as { blueprintJson: string } | undefined;
    const initialJson = active?.blueprintJson ?? serializeBlueprint(createBlueprint());
    sqlite.prepare("INSERT OR IGNORE INTO workflow_working (id, revision, blueprint_json, updated_at) VALUES (?, ?, ?, ?)")
      .run(workingId, 0, initialJson, Date.now());
    row = sqlite.prepare("SELECT revision, blueprint_json AS blueprintJson, updated_at AS updatedAt FROM workflow_working WHERE id = ?").get(workingId) as WorkingRow;
  }
  const blueprint = parseStoredBlueprint(row.blueprintJson);
  let active = sqlite.prepare("SELECT value FROM app_meta WHERE key = ?").get(activeScriptKey) as { value: string } | undefined;
  if (!active) {
    const initialRow = row;
    sqlite.transaction(() => {
      sqlite.prepare("INSERT OR IGNORE INTO workflow_scripts (id, title, current_stage, blueprint_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(legacyScriptId, blueprint.metadata.title, blueprint.workflowState.currentStage, initialRow.blueprintJson, Date.parse(blueprint.metadata.createdAt) || initialRow.updatedAt, initialRow.updatedAt);
      sqlite.prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)").run(activeScriptKey, legacyScriptId);
      sqlite.prepare("INSERT OR IGNORE INTO workflow_version_scripts (version, script_id) SELECT version, ? FROM workflow_versions").run(legacyScriptId);
    })();
    active = sqlite.prepare("SELECT value FROM app_meta WHERE key = ?").get(activeScriptKey) as { value: string };
  }
  return { blueprint, revision: row.revision, activeScriptId: active.value };
}

/** Reads of library metadata must not repeatedly parse large Blueprint drafts. */
function activeScriptIdForRead(expectedScriptId?: string): string {
  const active = sqlite.prepare("SELECT value FROM app_meta WHERE key = ?").get(activeScriptKey) as { value: string } | undefined;
  const scriptId = active?.value ?? getWorkingBlueprint().activeScriptId;
  if (expectedScriptId !== undefined && expectedScriptId !== scriptId) {
    throw new WorkflowStoreError("活动剧本已切换，请刷新剧本中心后重试。", 409, "REVISION_CONFLICT");
  }
  return scriptId;
}

export function listBlueprintVersions(): VersionSummary[] {
  const activeScriptId = activeScriptIdForRead();
  const rows = sqlite.prepare(`SELECT ${versionColumns} FROM workflow_version_scripts ownership JOIN workflow_versions v ON v.version = ownership.version WHERE ownership.script_id = ? ORDER BY ownership.version DESC`).all(activeScriptId) as VersionRow[];
  return rows.map(publicVersion);
}

export function listWorkflowScripts(): ScriptListResponse {
  const activeScriptId = activeScriptIdForRead();
  const rows = sqlite.prepare(`SELECT s.id, s.title, s.current_stage AS currentStage, s.created_at AS createdAt, s.updated_at AS updatedAt,
    (SELECT COUNT(*) FROM workflow_version_scripts ownership WHERE ownership.script_id = s.id) AS versionCount
    FROM workflow_scripts s ORDER BY s.updated_at DESC, s.id`).all() as Array<{ id: string; title: string; currentStage: StageId; createdAt: number; updatedAt: number; versionCount: number }>;
  return { activeScriptId, scripts: rows.map((row) => ({ ...row, createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString() })) };
}

/** Optional read guard prevents a second browser tab's switch from changing an in-flight export. */
export function assertActiveScript(expectedScriptId?: string): ReturnType<typeof getWorkingBlueprint> {
  activeScriptIdForRead(expectedScriptId);
  return getWorkingBlueprint();
}

export function getWorkflowResponse(): WorkflowResponse {
  return { ...getWorkingBlueprint(), versions: listBlueprintVersions() };
}

export function assertWorkingRevision(expectedRevision: number): ReturnType<typeof getWorkingBlueprint> {
  const current = getWorkingBlueprint();
  if (current.revision !== expectedRevision) {
    throw new WorkflowStoreError("工作副本已有新修改，请刷新后重新操作。", 409, "REVISION_CONFLICT");
  }
  return current;
}

/** Save is atomic and does not keep a transaction open during model requests. */
export function saveWorkingBlueprint(expectedRevision: number, blueprint: Blueprint): WorkflowResponse {
  const next = structuredClone(blueprint);
  next.metadata.updatedAt = new Date().toISOString();
  const json = serializeBlueprint(next);
  return sqlite.transaction(() => {
    const activeScriptId = activeScriptIdForRead();
    const now = Date.now();
    const updated = sqlite.prepare("UPDATE workflow_working SET blueprint_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?")
      .run(json, now, workingId, expectedRevision);
    if (updated.changes !== 1) throw new WorkflowStoreError("工作副本已有新修改，请刷新后重新操作。", 409, "REVISION_CONFLICT");
    const draft = sqlite.prepare("UPDATE workflow_scripts SET title = ?, current_stage = ?, blueprint_json = ?, updated_at = ? WHERE id = ?")
      .run(next.metadata.title, next.workflowState.currentStage, json, now, activeScriptId);
    if (draft.changes !== 1) throw new WorkflowStoreError("当前剧本草稿不存在，未覆盖本地数据。");
    return { blueprint: next, revision: expectedRevision + 1, activeScriptId, versions: listBlueprintVersions() };
  })();
}

function assertCanSwitch(blueprint: Blueprint): void {
  if (blueprint.workflowState.activeGeneration) throw new WorkflowStoreError("请先完成或取消当前生成，再新建或切换剧本。", 409, "WORKFLOW_CONSTRAINT");
}

function activateScript(current: ReturnType<typeof getWorkingBlueprint>, scriptId: string, blueprintJson: string): WorkflowResponse {
  // Flush the outgoing raw draft inside the same transaction that changes the active identity.
  sqlite.prepare(`UPDATE workflow_scripts SET title = ?, current_stage = ?, blueprint_json = (SELECT blueprint_json FROM workflow_working WHERE id = ?),
    updated_at = (SELECT updated_at FROM workflow_working WHERE id = ?) WHERE id = ?`)
    .run(current.blueprint.metadata.title, current.blueprint.workflowState.currentStage, workingId, workingId, current.activeScriptId);
  const result = sqlite.prepare("UPDATE workflow_working SET blueprint_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?")
    .run(blueprintJson, Date.now(), workingId, current.revision);
  if (result.changes !== 1) throw new WorkflowStoreError("工作副本已有新修改，请刷新后重新操作。", 409, "REVISION_CONFLICT");
  sqlite.prepare("UPDATE app_meta SET value = ? WHERE key = ?").run(scriptId, activeScriptKey);
  return getWorkflowResponse();
}

export function createWorkflowScript(expectedRevision: number, title: string): WorkflowResponse {
  return sqlite.transaction(() => {
    const current = assertWorkingRevision(expectedRevision);
    assertCanSwitch(current.blueprint);
    const blueprint = createBlueprint(title);
    blueprint.storyInput.name = title;
    const json = serializeBlueprint(blueprint);
    const scriptId = `script-${randomUUID()}`;
    const now = Date.now();
    sqlite.prepare("INSERT INTO workflow_scripts (id, title, current_stage, blueprint_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(scriptId, title, "story", json, now, now);
    return activateScript(current, scriptId, json);
  })();
}

export function openWorkflowScript(expectedRevision: number, scriptId: string): WorkflowResponse {
  return sqlite.transaction(() => {
    const current = assertWorkingRevision(expectedRevision);
    assertCanSwitch(current.blueprint);
    const target = sqlite.prepare("SELECT blueprint_json AS blueprintJson FROM workflow_scripts WHERE id = ?").get(scriptId) as { blueprintJson: string } | undefined;
    if (!target) throw new WorkflowStoreError("剧本不存在。", 404, "NOT_FOUND");
    parseStoredBlueprint(target.blueprintJson);
    if (scriptId === current.activeScriptId) return getWorkflowResponse();
    return activateScript(current, scriptId, target.blueprintJson);
  })();
}

/** Snapshot INSERT and working-copy update share a short transaction; history cannot be rewritten. */
export function createBlueprintVersion(
  expectedRevision: number,
  description: string,
  userNote: string,
  finalized: boolean,
): WorkflowResponse {
  return sqlite.transaction(() => {
    const current = assertWorkingRevision(expectedRevision);
    if (current.blueprint.workflowState.activeGeneration) {
      throw new WorkflowStoreError("请先完成或取消当前生成，再创建版本。", 409, "WORKFLOW_CONSTRAINT");
    }
    const latest = sqlite.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM workflow_versions").get() as { version: number };
    const version = latest.version + 1;
    const proposedParent = current.blueprint.metadata.parentVersion;
    const parentVersion = proposedParent && sqlite.prepare("SELECT 1 FROM workflow_version_scripts WHERE version = ? AND script_id = ?").get(proposedParent, current.activeScriptId)
      ? proposedParent : null;
    const now = Date.now();
    const snapshot = structuredClone(current.blueprint);
    snapshot.blueprintVersion = version;
    snapshot.metadata.parentVersion = parentVersion;
    snapshot.metadata.description = description;
    snapshot.metadata.userNote = userNote;
    snapshot.metadata.updatedAt = new Date(now).toISOString();
    const json = serializeBlueprint(snapshot);
    sqlite.prepare(`INSERT INTO workflow_versions (version, parent_version, created_at, description, user_note, finalized, workflow_state_json, blueprint_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(version, parentVersion, now, description, userNote, finalized ? 1 : 0, JSON.stringify(blueprintForExchange(snapshot).workflowState), json);
    // The next working snapshot derives from this newly created version; restoring changes this parent explicitly.
    const working = structuredClone(snapshot);
    working.metadata.parentVersion = version;
    return saveWorkingBlueprint(expectedRevision, working);
  })();
}

export function getBlueprintVersion(version: number, expectedScriptId?: string): VersionSnapshot {
  const activeScriptId = activeScriptIdForRead(expectedScriptId);
  const row = sqlite.prepare(`SELECT ${versionColumns}, v.blueprint_json AS blueprintJson FROM workflow_version_scripts ownership JOIN workflow_versions v ON v.version = ownership.version WHERE ownership.version = ? AND ownership.script_id = ?`).get(version, activeScriptId) as VersionRow | undefined;
  if (!row?.blueprintJson) throw new WorkflowStoreError("历史版本不存在。", 404, "NOT_FOUND");
  return { ...publicVersion(row), blueprint: parseStoredBlueprint(row.blueprintJson) };
}

/** Copy a historical snapshot into the working row while retaining every existing history record. */
export function restoreBlueprintVersion(expectedRevision: number, version: number): WorkflowResponse {
  return sqlite.transaction(() => {
    assertWorkingRevision(expectedRevision);
    const snapshot = getBlueprintVersion(version);
    const working = structuredClone(snapshot.blueprint);
    working.metadata.parentVersion = version;
    working.workflowState.activeGeneration = null;
    return saveWorkingBlueprint(expectedRevision, working);
  })();
}
