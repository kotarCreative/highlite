/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import type * as auth from "../auth.js";
import type * as bootstrapOwner from "../bootstrapOwner.js";
import type * as captureUploadHttp from "../captureUploadHttp.js";
import type * as captureUploads from "../captureUploads.js";
import type * as crons from "../crons.js";
import type * as embeds from "../embeds.js";
import type * as http from "../http.js";
import type * as integrationStore from "../integrationStore.js";
import type * as integrations from "../integrations.js";
import type * as lib_authUrls from "../lib/authUrls.js";
import type * as lib_automationExecutor from "../lib/automationExecutor.js";
import type * as lib_automationModel from "../lib/automationModel.js";
import type * as lib_automationSecrets from "../lib/automationSecrets.js";
import type * as lib_captureCapability from "../lib/captureCapability.js";
import type * as lib_captureConfig from "../lib/captureConfig.js";
import type * as lib_capturePolicy from "../lib/capturePolicy.js";
import type * as lib_embedPolicy from "../lib/embedPolicy.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_integrationPolicy from "../lib/integrationPolicy.js";
import type * as lib_integrationProviders from "../lib/integrationProviders.js";
import type * as lib_integrationSecrets from "../lib/integrationSecrets.js";
import type * as lib_integrationValidators from "../lib/integrationValidators.js";
import type * as lib_mail from "../lib/mail.js";
import type * as lib_mcp from "../lib/mcp.js";
import type * as lib_mcpOAuth from "../lib/mcpOAuth.js";
import type * as lib_recordingArtifactConfig from "../lib/recordingArtifactConfig.js";
import type * as lib_recordingArtifacts from "../lib/recordingArtifacts.js";
import type * as lib_recordingContract from "../lib/recordingContract.js";
import type * as lib_sessionAutomation from "../lib/sessionAutomation.js";
import type * as lib_sessionAutomationValidators from "../lib/sessionAutomationValidators.js";
import type * as lib_sessionMetadata from "../lib/sessionMetadata.js";
import type * as lib_tenant from "../lib/tenant.js";
import type * as lib_validation from "../lib/validation.js";
import type * as lib_workflowAuthoring from "../lib/workflowAuthoring.js";
import type * as lib_workflowDisclosure from "../lib/workflowDisclosure.js";
import type * as lib_workflowOutput from "../lib/workflowOutput.js";
import type * as lib_workflowPlan from "../lib/workflowPlan.js";
import type * as lib_workflowPlanApproval from "../lib/workflowPlanApproval.js";
import type * as lib_workflowPolicy from "../lib/workflowPolicy.js";
import type * as lib_workflowRecording from "../lib/workflowRecording.js";
import type * as lib_workflowRunValidators from "../lib/workflowRunValidators.js";
import type * as lib_workflowValidators from "../lib/workflowValidators.js";
import type * as lib_workspaces from "../lib/workspaces.js";
import type * as sessionAutomation from "../sessionAutomation.js";
import type * as sessionAutomationAction from "../sessionAutomationAction.js";
import type * as sessionAutomationHttp from "../sessionAutomationHttp.js";
import type * as workflows from "../workflows.js";
import type * as workspaces from "../workspaces.js";

/**
 * A utility for referencing Convex functions in your app's API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  bootstrapOwner: typeof bootstrapOwner;
  captureUploadHttp: typeof captureUploadHttp;
  captureUploads: typeof captureUploads;
  crons: typeof crons;
  embeds: typeof embeds;
  http: typeof http;
  integrationStore: typeof integrationStore;
  integrations: typeof integrations;
  "lib/authUrls": typeof lib_authUrls;
  "lib/automationExecutor": typeof lib_automationExecutor;
  "lib/automationModel": typeof lib_automationModel;
  "lib/automationSecrets": typeof lib_automationSecrets;
  "lib/captureCapability": typeof lib_captureCapability;
  "lib/captureConfig": typeof lib_captureConfig;
  "lib/capturePolicy": typeof lib_capturePolicy;
  "lib/embedPolicy": typeof lib_embedPolicy;
  "lib/errors": typeof lib_errors;
  "lib/integrationPolicy": typeof lib_integrationPolicy;
  "lib/integrationProviders": typeof lib_integrationProviders;
  "lib/integrationSecrets": typeof lib_integrationSecrets;
  "lib/integrationValidators": typeof lib_integrationValidators;
  "lib/mail": typeof lib_mail;
  "lib/mcp": typeof lib_mcp;
  "lib/mcpOAuth": typeof lib_mcpOAuth;
  "lib/recordingArtifactConfig": typeof lib_recordingArtifactConfig;
  "lib/recordingArtifacts": typeof lib_recordingArtifacts;
  "lib/recordingContract": typeof lib_recordingContract;
  "lib/sessionAutomation": typeof lib_sessionAutomation;
  "lib/sessionAutomationValidators": typeof lib_sessionAutomationValidators;
  "lib/sessionMetadata": typeof lib_sessionMetadata;
  "lib/tenant": typeof lib_tenant;
  "lib/validation": typeof lib_validation;
  "lib/workflowAuthoring": typeof lib_workflowAuthoring;
  "lib/workflowDisclosure": typeof lib_workflowDisclosure;
  "lib/workflowOutput": typeof lib_workflowOutput;
  "lib/workflowPlan": typeof lib_workflowPlan;
  "lib/workflowPlanApproval": typeof lib_workflowPlanApproval;
  "lib/workflowPolicy": typeof lib_workflowPolicy;
  "lib/workflowRecording": typeof lib_workflowRecording;
  "lib/workflowRunValidators": typeof lib_workflowRunValidators;
  "lib/workflowValidators": typeof lib_workflowValidators;
  "lib/workspaces": typeof lib_workspaces;
  sessionAutomation: typeof sessionAutomation;
  sessionAutomationAction: typeof sessionAutomationAction;
  sessionAutomationHttp: typeof sessionAutomationHttp;
  workflows: typeof workflows;
  workspaces: typeof workspaces;
}>;
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("../betterAuth/_generated/component.js").ComponentApi<"betterAuth">;
};
