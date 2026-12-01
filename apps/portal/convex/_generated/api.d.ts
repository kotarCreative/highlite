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
import type * as bootstrapOwner from "../bootstrapOwner.js";
import type * as captureUploadHttp from "../captureUploadHttp.js";
import type * as captureUploads from "../captureUploads.js";
import type * as crons from "../crons.js";
import type * as embeds from "../embeds.js";
import type * as http from "../http.js";
import type * as lib_authUrls from "../lib/authUrls.js";
import type * as lib_captureConfig from "../lib/captureConfig.js";
import type * as lib_capturePolicy from "../lib/capturePolicy.js";
import type * as lib_embedPolicy from "../lib/embedPolicy.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_mail from "../lib/mail.js";
import type * as lib_tenant from "../lib/tenant.js";
import type * as lib_validation from "../lib/validation.js";
import type * as lib_workspaces from "../lib/workspaces.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  bootstrapOwner: typeof bootstrapOwner;
  captureUploadHttp: typeof captureUploadHttp;
  captureUploads: typeof captureUploads;
  crons: typeof crons;
  embeds: typeof embeds;
  http: typeof http;
  "lib/authUrls": typeof lib_authUrls;
  "lib/captureConfig": typeof lib_captureConfig;
  "lib/capturePolicy": typeof lib_capturePolicy;
  "lib/embedPolicy": typeof lib_embedPolicy;
  "lib/errors": typeof lib_errors;
  "lib/mail": typeof lib_mail;
  "lib/tenant": typeof lib_tenant;
  "lib/validation": typeof lib_validation;
  "lib/workspaces": typeof lib_workspaces;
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
