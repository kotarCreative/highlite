/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as automations_agentRunner from "../automations/agentRunner.js";
import type * as automations_automationExecutor from "../automations/automationExecutor.js";
import type * as automations_automationModel from "../automations/automationModel.js";
import type * as automations_automationSecrets from "../automations/automationSecrets.js";
import type * as automations_judgeRunner from "../automations/judgeRunner.js";
import type * as automations_judgeSessionContext from "../automations/judgeSessionContext.js";
import type * as automations_runOutcome from "../automations/runOutcome.js";
import type * as automations_runTrace from "../automations/runTrace.js";
import type * as automations_sessionAutomation from "../automations/sessionAutomation.js";
import type * as automations_sessionAutomationValidators from "../automations/sessionAutomationValidators.js";
import type * as automations_toolInputSchema from "../automations/toolInputSchema.js";
import type * as automations_workflowAuthoring from "../automations/workflowAuthoring.js";
import type * as automations_workflowDisclosure from "../automations/workflowDisclosure.js";
import type * as automations_workflowOutput from "../automations/workflowOutput.js";
import type * as automations_workflowPatch from "../automations/workflowPatch.js";
import type * as automations_workflowPlan from "../automations/workflowPlan.js";
import type * as automations_workflowPlanApproval from "../automations/workflowPlanApproval.js";
import type * as automations_workflowPolicy from "../automations/workflowPolicy.js";
import type * as automations_workflowRecording from "../automations/workflowRecording.js";
import type * as automations_workflowRunValidators from "../automations/workflowRunValidators.js";
import type * as automations_workflowValidators from "../automations/workflowValidators.js";
import type * as bootstrapOwner from "../bootstrapOwner.js";
import type * as captureUploadHttp from "../captureUploadHttp.js";
import type * as captureUploads from "../captureUploads.js";
import type * as captures_captureCapability from "../captures/captureCapability.js";
import type * as captures_captureConfig from "../captures/captureConfig.js";
import type * as captures_capturePolicy from "../captures/capturePolicy.js";
import type * as captures_embedPolicy from "../captures/embedPolicy.js";
import type * as captures_recordingArtifactConfig from "../captures/recordingArtifactConfig.js";
import type * as captures_recordingArtifacts from "../captures/recordingArtifacts.js";
import type * as captures_recordingContract from "../captures/recordingContract.js";
import type * as captures_registeredSite from "../captures/registeredSite.js";
import type * as captures_sessionContextContract from "../captures/sessionContextContract.js";
import type * as captures_sessionMetadata from "../captures/sessionMetadata.js";
import type * as crons from "../crons.js";
import type * as embeds from "../embeds.js";
import type * as http from "../http.js";
import type * as integrationStore from "../integrationStore.js";
import type * as integrations from "../integrations.js";
import type * as integrations_integrationPolicy from "../integrations/integrationPolicy.js";
import type * as integrations_integrationProviders from "../integrations/integrationProviders.js";
import type * as integrations_integrationSecrets from "../integrations/integrationSecrets.js";
import type * as integrations_integrationValidators from "../integrations/integrationValidators.js";
import type * as integrations_mcp from "../integrations/mcp.js";
import type * as integrations_mcpConnection from "../integrations/mcpConnection.js";
import type * as integrations_mcpOAuth from "../integrations/mcpOAuth.js";
import type * as lib_authUrls from "../lib/authUrls.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_mail from "../lib/mail.js";
import type * as lib_tenant from "../lib/tenant.js";
import type * as lib_validation from "../lib/validation.js";
import type * as lib_workspaces from "../lib/workspaces.js";
import type * as sessionAutomation from "../sessionAutomation.js";
import type * as sessionAutomationAction from "../sessionAutomationAction.js";
import type * as sessionAutomationHttp from "../sessionAutomationHttp.js";
import type * as workflows from "../workflows.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  "automations/agentRunner": typeof automations_agentRunner;
  "automations/automationExecutor": typeof automations_automationExecutor;
  "automations/automationModel": typeof automations_automationModel;
  "automations/automationSecrets": typeof automations_automationSecrets;
  "automations/judgeRunner": typeof automations_judgeRunner;
  "automations/judgeSessionContext": typeof automations_judgeSessionContext;
  "automations/runOutcome": typeof automations_runOutcome;
  "automations/runTrace": typeof automations_runTrace;
  "automations/sessionAutomation": typeof automations_sessionAutomation;
  "automations/sessionAutomationValidators": typeof automations_sessionAutomationValidators;
  "automations/toolInputSchema": typeof automations_toolInputSchema;
  "automations/workflowAuthoring": typeof automations_workflowAuthoring;
  "automations/workflowDisclosure": typeof automations_workflowDisclosure;
  "automations/workflowOutput": typeof automations_workflowOutput;
  "automations/workflowPatch": typeof automations_workflowPatch;
  "automations/workflowPlan": typeof automations_workflowPlan;
  "automations/workflowPlanApproval": typeof automations_workflowPlanApproval;
  "automations/workflowPolicy": typeof automations_workflowPolicy;
  "automations/workflowRecording": typeof automations_workflowRecording;
  "automations/workflowRunValidators": typeof automations_workflowRunValidators;
  "automations/workflowValidators": typeof automations_workflowValidators;
  bootstrapOwner: typeof bootstrapOwner;
  captureUploadHttp: typeof captureUploadHttp;
  captureUploads: typeof captureUploads;
  "captures/captureCapability": typeof captures_captureCapability;
  "captures/captureConfig": typeof captures_captureConfig;
  "captures/capturePolicy": typeof captures_capturePolicy;
  "captures/embedPolicy": typeof captures_embedPolicy;
  "captures/recordingArtifactConfig": typeof captures_recordingArtifactConfig;
  "captures/recordingArtifacts": typeof captures_recordingArtifacts;
  "captures/recordingContract": typeof captures_recordingContract;
  "captures/registeredSite": typeof captures_registeredSite;
  "captures/sessionContextContract": typeof captures_sessionContextContract;
  "captures/sessionMetadata": typeof captures_sessionMetadata;
  crons: typeof crons;
  embeds: typeof embeds;
  http: typeof http;
  integrationStore: typeof integrationStore;
  integrations: typeof integrations;
  "integrations/integrationPolicy": typeof integrations_integrationPolicy;
  "integrations/integrationProviders": typeof integrations_integrationProviders;
  "integrations/integrationSecrets": typeof integrations_integrationSecrets;
  "integrations/integrationValidators": typeof integrations_integrationValidators;
  "integrations/mcp": typeof integrations_mcp;
  "integrations/mcpConnection": typeof integrations_mcpConnection;
  "integrations/mcpOAuth": typeof integrations_mcpOAuth;
  "lib/authUrls": typeof lib_authUrls;
  "lib/errors": typeof lib_errors;
  "lib/mail": typeof lib_mail;
  "lib/tenant": typeof lib_tenant;
  "lib/validation": typeof lib_validation;
  "lib/workspaces": typeof lib_workspaces;
  sessionAutomation: typeof sessionAutomation;
  sessionAutomationAction: typeof sessionAutomationAction;
  sessionAutomationHttp: typeof sessionAutomationHttp;
  workflows: typeof workflows;
  workspaces: typeof workspaces;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("../betterAuth/_generated/component.js").ComponentApi<"betterAuth">;
};
