import type { Blueprint, VersionSummary } from "../../shared/workflow";
import { WorkflowController } from "./workflowApi";

// Overview and the workbench observe the same draft and revision queue.
export const workflowController = new WorkflowController<Blueprint, VersionSummary>();
