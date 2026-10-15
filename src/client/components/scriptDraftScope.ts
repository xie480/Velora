import { createContext, useContext } from "react";

/** Workbench identity for browser-only incomplete field drafts. */
export const ScriptDraftScopeContext = createContext<string | null>(null);

/** Old unscoped keys belong exclusively to the migrated legacy script. */
export function useScriptDraftKey(legacyKey: string): string {
  const scriptId = useContext(ScriptDraftScopeContext);
  return !scriptId || scriptId === "script-legacy" ? legacyKey : `${legacyKey}.script.${encodeURIComponent(scriptId)}`;
}
