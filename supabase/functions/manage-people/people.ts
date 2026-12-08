/**
 * Add a person, remove their access, restore it, set them a new password or change their email
 * address: the GoTrue half of the People tab. A function and not an RPC because GoTrue's admin API
 * needs the secret key, which is not in the database.
 *
 * Administrator only, checked twice: here, from the caller's session, before any admin call; and by
 * the SECURITY DEFINER function each act calls in the caller's session, which also writes its audit
 * row. Removing, restoring, setting a password and changing an address call the database FIRST, so
 * its rules (not your own account, not the last Administrator who can sign in) are decided before
 * GoTrue changes anything. Removing bans the account and never deletes it: the Audit Trail names
 * the person through it. It does delete the picture the person put on their account.
 *
 * A new account without a mail relay, and every new password, is minted here and returned once.
 * Nothing stores or logs it; GoTrue keeps only its hash.
 *
 * `add` takes an optional display name. It is checked before GoTrue makes the account, so a bad name
 * refuses the whole add, and set with set_display_name() in the caller's session once the role is.
 *
 * `reset-mfa` deletes a person's second factors and nothing else, decided and recorded in the
 * database as a new password is. `remove-picture` deletes the picture someone put on their account,
 * the same way.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { corsHeaders } from "../_shared/cors.ts";
import { gatewayKey } from "../_shared/gatewayKey.ts";
import { serverError } from "../_shared/failure.ts";
import { resolveUserRole } from "../_shared/roles.ts";
import { secondFactorRefusal } from "../_shared/secondFactor.ts";
import { serviceRoleClient } from "../_shared/serviceClient.ts";
// The validator CI keeps byte-identical with the frontend's; see mint-service-token.
import { isUuid } from "../approve-quarantine/isUuid.ts";
import { displayNameProblem, normaliseDisplayName } from "./displayName.ts";

/** The four roles a person may hold; set_person_role() refuses anything else as well. */
export const ROLES = ["Administrator", "Shopfloor_Manager", "Operator", "Auditor"];

/** About a hundred years. GoTrue has no permanent ban; `none` lifts one. */
export const BAN_DURATION = "876000h";

/** A person's picture: one object each, read by every role, written by its owner (storage-policies.sql). */
export const PICTURE_BUCKET = "avatars";
export const picturePath = (userId: string) => `${userId}/avatar`;

const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

/** The shape `npm run setup` gives the first administrator's password: 24 characters with no
 *  look-alikes, about 119 bits, in groups of six. */
export function initialPassword(): string {
  // Rejection sampling: a byte at or above the largest multiple of 31 is dropped, so every
  // character is equally likely.
  const limit = 256 - (256 % ALPHABET.length);
  const chars: string[] = [];
  while (chars.length < 24) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte < limit && chars.length < 24) chars.push(ALPHABET[byte % ALPHABET.length]);
    }
  }
  return [0, 6, 12, 18].map((i) => chars.slice(i, i + 6).join("")).join("-");
}

/** ensure_first_administrator()'s test of an address, so both paths accept the same ones. */
const EMAIL = /^[^@\s]+@[^@\s]+$/;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    // no-store: a response can carry a password.
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

type DbError = { code?: string; message?: string };
type AuthError = { status?: number; code?: string; message?: string };
// deno-lint-ignore no-explicit-any -- clients created without a schema type
type Client = SupabaseClient<any, any, any>;

const FN = "manage-people";

/** The SQLSTATEs the People functions raise for a refusal the caller can act on. */
const REFUSALS: Record<string, number> = { "42501": 403, P0002: 404, P0001: 409, "22023": 400 };

/**
 * A database refusal the caller can act on, as its status with the database's own sentence. Any
 * other failure is ours: it answers `what` and a request id, and the error goes to the log.
 */
function dbRefusal(req: Request, error: DbError, what: string): Response {
  const status = REFUSALS[error.code ?? ""];
  if (!status) return serverError(req, FN, error, { error: what, context: what });
  return json(status, { error: what, details: error.message });
}

/**
 * A GoTrue refusal: an address already in use or a bad value is the caller's to fix, with GoTrue's
 * sentence. GoTrue failing or not answering is not: a 502 with `what`, and the error in the log.
 */
function authRefusal(req: Request, error: AuthError, what: string): Response {
  if (error.code === "email_exists" || error.code === "user_already_exists" ||
    /already (been )?registered|already exists/i.test(error.message ?? "")) {
    return json(409, { error: what, details: "An account with this email address already exists." });
  }
  if (error.status === 404) {
    return json(404, { error: what, details: "The sign-in service has no such account." });
  }
  if (error.status && error.status >= 400 && error.status < 500) {
    return json(400, { error: what, details: error.message });
  }
  return serverError(req, FN, error, {
    status: 502,
    error: error.status
      ? `${what}: the sign-in service failed. Nothing was changed.`
      : `${what}: the sign-in service did not answer. Nothing was changed; retry.`,
    context: `GoTrue answered ${error.status ?? "without a status"}`,
  });
}

function targetOf(
  body: Record<string, unknown>,
  callerId: string,
  ownRefusal = "You cannot change your own access. Ask another Administrator.",
): string | Response {
  const userId = typeof body.user_id === "string" ? body.user_id.trim() : "";
  if (!isUuid(userId)) {
    return json(400, { error: "Malformed request", details: "`user_id` must be the person's UUID." });
  }
  if (userId === callerId) {
    return json(403, { error: "Forbidden", details: ownRefusal });
  }
  return userId;
}

async function addPerson(req: Request, body: Record<string, unknown>, caller: Client, admin: Client): Promise<Response> {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) {
    return json(400, { error: "Malformed request", details: "`email` must be an email address." });
  }
  const role = typeof body.role === "string" ? body.role : "";
  if (!ROLES.includes(role)) {
    return json(400, { error: "Malformed request", details: `\`role\` must be one of ${ROLES.join(", ")}.` });
  }
  // Optional. Refused here, before GoTrue makes anything, so a bad name refuses the whole add.
  if (body.display_name !== undefined && body.display_name !== null && typeof body.display_name !== "string") {
    return json(400, { error: "Malformed request", details: "`display_name` must be text." });
  }
  const nameProblem = displayNameProblem(body.display_name);
  if (nameProblem) {
    return json(400, { error: "The person was not added", details: nameProblem });
  }
  const displayName = normaliseDisplayName(body.display_name);

  // Asked first, because GoTrue's invitation to an address it already holds, unconfirmed, re-sends
  // to that account instead of refusing, and that account is not this request's to record or undo.
  const { data: people, error: listError } = await caller.rpc("list_people");
  if (listError) return dbRefusal(req, listError, "The person was not added");
  if (((people ?? []) as { email?: string | null }[]).some((p) => p.email?.toLowerCase() === email)) {
    return json(409, { error: "The person was not added", details: "An account with this email address already exists." });
  }

  // An invitation when GoTrue can send mail: the person chooses their own password from the link.
  const invited = Deno.env.get("AUTH_SMTP_CONFIGURED") === "true";
  let password: string | null = null;
  let created: { id?: string; created_at?: string; last_sign_in_at?: string | null } | null = null;
  if (invited) {
    const redirectTo = Deno.env.get("AUTH_INVITE_REDIRECT_URL") || undefined;
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email, redirectTo ? { redirectTo } : {});
    if (error) return authRefusal(req, error, "The invitation was not sent");
    created = data.user;
  } else {
    password = initialPassword();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) return authRefusal(req, error, "The account was not created");
    created = data.user;
  }
  const userId = created?.id;
  if (!userId) {
    return serverError(req, FN, new Error("GoTrue answered without the new account's id"), {
      status: 502,
      error: "The person was not added: the sign-in service returned no account.",
    });
  }

  // The role and the audit row, as the caller. If they fail, an account this request created is
  // deleted again rather than left with no role and no record; it has never been used.
  const { error: recordError } = await caller.rpc("record_person_added", {
    p_user_id: userId,
    p_role: role,
    p_invited: invited,
  });
  if (recordError) {
    const fresh = !created?.last_sign_in_at &&
      Date.now() - Date.parse(created?.created_at ?? "") < 10 * 60_000;
    const { error: undoError } = fresh ? await admin.auth.admin.deleteUser(userId) : { error: { message: "not new" } };
    if (undoError) {
      // Both failures in the one log line.
      const failure = { code: recordError.code, message: `${recordError.message}; not deleted: ${undoError.message}` };
      return serverError(req, FN, failure, {
        error: "The person was not added, and the account made for this address was not deleted. " +
          "Check its role and access on the People tab.",
        context: `recording new account ${userId}`,
      });
    }
    return dbRefusal(req, recordError, "The person was not added");
  }

  // The name, as the caller, so the audit row names them. The person exists by now, so a failure
  // here is said beside the success rather than undoing it.
  let nameError: string | null = null;
  if (displayName) {
    const { error: nameRefusal } = await caller.rpc("set_display_name", { p_user_id: userId, p_name: displayName });
    if (nameRefusal) {
      console.error("manage-people: setting a new account's display name failed:", userId, nameRefusal.message);
      nameError = "Their display name was not set. Open their row and select Change Name to set it.";
    }
  }

  return json(200, {
    user_id: userId,
    email,
    role,
    invited,
    display_name: nameError ? null : displayName,
    ...(nameError ? { name_error: nameError } : {}),
    ...(password ? { password } : {}),
  });
}

async function removeAccess(req: Request, body: Record<string, unknown>, callerId: string, caller: Client, admin: Client) {
  const userId = targetOf(body, callerId);
  if (userId instanceof Response) return userId;

  const { error } = await caller.rpc("remove_person_access", { p_user_id: userId });
  if (error) return dbRefusal(req, error, "Access was not removed");

  // The picture goes with the access: nobody needs it, and it is a photo of a person. The object,
  // as service_role, then the column, before the ban: until the ban is made the person reads as
  // Sign-in still open, which offers Remove Access again, and a removal already made answers false
  // above, so selecting it again finishes every step.
  const { error: pictureError } = await admin.storage.from(PICTURE_BUCKET).remove([picturePath(userId)]);
  const { error: forgetError } = pictureError
    ? { error: null }
    : await admin.rpc("forget_person_picture", { p_user_id: userId });
  if (pictureError || forgetError) {
    return serverError(req, FN, pictureError ?? forgetError, {
      status: pictureError ? 502 : 500,
      error: "Sign-in is not blocked yet, and their picture is not deleted. Their role is removed, so " +
        "they can do nothing that needs one, but the picture on their account could not be deleted. " +
        "Select Remove Access again.",
      context: `deleting the picture of ${userId}`,
    });
  }

  const { error: banError } = await admin.auth.admin.updateUserById(userId, { ban_duration: BAN_DURATION });
  if (banError) {
    return serverError(req, FN, banError, {
      status: 502,
      error: "Sign-in is not blocked yet. Their role is removed, so they can do nothing that needs " +
        "one, but the sign-in service did not block the account. Select Remove Access again.",
      context: `banning ${userId}`,
    });
  }
  return json(200, { user_id: userId, access: "removed" });
}

async function restoreAccess(req: Request, body: Record<string, unknown>, callerId: string, caller: Client, admin: Client) {
  const userId = targetOf(body, callerId);
  if (userId instanceof Response) return userId;

  const { data: role, error } = await caller.rpc("restore_person_access", { p_user_id: userId });
  if (error) return dbRefusal(req, error, "Access was not restored");

  const { error: unbanError } = await admin.auth.admin.updateUserById(userId, { ban_duration: "none" });
  if (unbanError) {
    return serverError(req, FN, unbanError, {
      status: 502,
      error: "Sign-in is still blocked. Their role is back, but the sign-in service did not lift " +
        "the block. Select Restore Access again.",
      context: `lifting the ban on ${userId}`,
    });
  }
  return json(200, { user_id: userId, access: "active", role: typeof role === "string" ? role : null });
}

/**
 * A new password for someone else, minted as `add` mints one, with or without a mail relay. One
 * function decides and records: called with p_check_only before GoTrue, so a refusal changes
 * nothing, and again after it to write PASSWORD_SET. If that record fails, the password WAS changed
 * and nobody has seen it, so the answer withholds it and says to set it again.
 */
async function setPassword(req: Request, body: Record<string, unknown>, callerId: string, caller: Client, admin: Client) {
  const userId = targetOf(body, callerId,
    "You cannot set your own password here. Use Change Password in your account menu.");
  if (userId instanceof Response) return userId;

  const { error } = await caller.rpc("record_person_password_set", { p_user_id: userId, p_check_only: true });
  if (error) return dbRefusal(req, error, "The password was not set");

  const password = initialPassword();
  const { error: authError } = await admin.auth.admin.updateUserById(userId, { password });
  if (authError) return authRefusal(req, authError, "The password was not set");

  const { error: recordError } = await caller.rpc("record_person_password_set", {
    p_user_id: userId,
    p_check_only: false,
  });
  if (recordError) {
    return serverError(req, FN, recordError, {
      error: "The password was changed but not recorded. Nobody has seen the new one: select Set " +
        "New Password again.",
      context: `recording a new password for ${userId}`,
    });
  }
  return json(200, { user_id: userId, password });
}

/**
 * Reset MFA: every second factor a person holds is deleted through GoTrue's admin API, for someone
 * who has lost their authenticator. record_person_mfa_reset() decides first with p_check_only, so a
 * refusal changes nothing, and after GoTrue writes MFA_RESET with how many went. Their sessions are
 * left alone (GoTrue lowers those that used a factor to aal1). A delete that fails part-way records
 * the ones that went and says to select Reset MFA again.
 */
async function resetMfa(req: Request, body: Record<string, unknown>, callerId: string, caller: Client, admin: Client) {
  const userId = targetOf(body, callerId,
    "You cannot reset your own MFA here. Remove your authenticators on your Profile page's MFA tab.");
  if (userId instanceof Response) return userId;

  const { error } = await caller.rpc("record_person_mfa_reset", { p_user_id: userId, p_check_only: true });
  if (error) return dbRefusal(req, error, "MFA was not reset");

  const { data: listed, error: listError } = await admin.auth.admin.mfa.listFactors({ userId });
  if (listError) return authRefusal(req, listError, "MFA was not reset");
  const factors = listed?.factors ?? [];

  let removed = 0;
  let deleteError: AuthError | null = null;
  for (const factor of factors) {
    const { error: e } = await admin.auth.admin.mfa.deleteFactor({ userId, id: factor.id });
    // Gone already, say by the person's own Remove: nothing of theirs is left to delete.
    if (e && e.status !== 404) {
      deleteError = e;
      break;
    }
    if (!e) removed++;
  }
  if (deleteError && removed === 0) return authRefusal(req, deleteError, "MFA was not reset");

  const { error: recordError } = await caller.rpc("record_person_mfa_reset", {
    p_user_id: userId,
    p_check_only: false,
    p_factors_removed: removed,
  });
  if (recordError) {
    return serverError(req, FN, recordError, {
      error: `${removed === 1 ? "One authenticator was" : `${removed} authenticators were`} removed, but the ` +
        "Audit Trail did not record it. The sign-in service's own log has the removal.",
      context: `recording a second-factor reset for ${userId}`,
    });
  }
  if (deleteError) {
    return serverError(req, FN, deleteError, {
      status: 502,
      error: `${removed} of their ${factors.length} authenticators were removed, and the sign-in service ` +
        "failed on the next. Select Reset MFA again to remove the rest.",
      context: `deleting a second factor of ${userId}`,
    });
  }
  return json(200, { user_id: userId, factors_removed: removed });
}

/**
 * Remove Picture: an Administrator deletes someone else's picture, which every signed-in role sees.
 * remove_person_picture() decides first with p_check_only, so a refusal deletes nothing. The object
 * goes as service_role, since the bucket admits only its owner to a write; then the same function
 * clears the column and writes PICTURE_REMOVED. The person may upload another.
 */
async function removePicture(req: Request, body: Record<string, unknown>, callerId: string, caller: Client, admin: Client) {
  const userId = targetOf(body, callerId,
    "You cannot remove your own picture here. Remove it on your Profile page's Account tab.");
  if (userId instanceof Response) return userId;

  const { error } = await caller.rpc("remove_person_picture", { p_user_id: userId, p_check_only: true });
  if (error) return dbRefusal(req, error, "The picture was not removed");

  const { error: deleteError } = await admin.storage.from(PICTURE_BUCKET).remove([picturePath(userId)]);
  if (deleteError) {
    return serverError(req, FN, deleteError, {
      status: 502,
      error: "The picture was not removed: storage did not delete it. Select Remove Picture again.",
      context: `deleting the picture of ${userId}`,
    });
  }

  // The object is gone, so a column still naming it reads as no picture until this is retried.
  const { error: recordError } = await caller.rpc("remove_person_picture", { p_user_id: userId, p_check_only: false });
  if (recordError) {
    return serverError(req, FN, recordError, {
      error: "The picture was deleted, but the Audit Trail did not record it. Select Remove Picture again " +
        "to record it.",
      context: `recording the removal of the picture of ${userId}`,
    });
  }
  return json(200, { user_id: userId, picture: null });
}

/**
 * A new address for someone else, in use at once: GoTrue's admin API sends no mail, and
 * `email_confirm` keeps the address confirmed, as `add` without a relay does. The database decides
 * first, so a refusal changes nothing, and answers with the address held. After GoTrue, the record
 * writes EMAIL_CHANGED and ends the person's sessions, whose tokens still carry the old address.
 * If that record fails, the address WAS changed, and the answer says so.
 */
async function changeEmail(req: Request, body: Record<string, unknown>, callerId: string, caller: Client, admin: Client) {
  const userId = targetOf(body, callerId, "You cannot change your own email address. Ask another Administrator.");
  if (userId instanceof Response) return userId;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) {
    return json(400, { error: "Malformed request", details: "`email` must be an email address." });
  }

  const { data: previous, error } = await caller.rpc("check_person_email_change", { p_user_id: userId, p_email: email });
  if (error) return dbRefusal(req, error, "The email address was not changed");

  const { error: authError } = await admin.auth.admin.updateUserById(userId, { email, email_confirm: true });
  if (authError) return authRefusal(req, authError, "The email address was not changed");

  const { data: ended, error: recordError } = await caller.rpc("record_person_email_change", {
    p_user_id: userId,
    p_old_email: previous,
    p_email: email,
  });
  if (recordError) {
    return serverError(req, FN, recordError, {
      error: "The email address was changed, but the change was not recorded and their sessions were " +
        "not ended. Select End Sessions for them on the People tab.",
      context: `recording a new email address for ${userId}`,
    });
  }
  return json(200, {
    user_id: userId,
    email,
    previous_email: typeof previous === "string" ? previous : null,
    sessions_ended: typeof ended === "number" ? ended : 0,
  });
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, { error: "Method not allowed", details: "Use POST." });
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return json(401, { error: "Unauthorized", details: "A signed-in session is required." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  // Nothing specific in the answer, as mint-service-token: the caller is not yet known.
  if (!supabaseUrl || !gatewayKey() || !serviceKey) {
    console.error("manage-people: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or SUPABASE_SERVICE_ROLE_KEY is not set");
    return json(500, { error: "Server misconfiguration" });
  }

  try {
    // The caller's own token, so the role lookup and every RPC run as them.
    const caller = createClient(supabaseUrl, gatewayKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userError } = await caller.auth.getUser(authHeader.slice("Bearer ".length));
    if (userError || !user) {
      return json(401, { error: "Invalid user token", details: userError?.message });
    }

    // Before any admin call, so a refused caller cannot make GoTrue do anything.
    if (await resolveUserRole(caller, user.id) !== "Administrator") {
      return json(403, {
        error: "Forbidden: Insufficient privileges",
        details: "Only an Administrator may add people, or change their access, password or email address.",
      });
    }
    // Reset MFA among them: an Administrator who has given their own code resets someone else's.
    const mfa = await secondFactorRefusal(serviceRoleClient(supabaseUrl, serviceKey), "Administrator", authHeader);
    if (mfa) return json(mfa.status, mfa.body);

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: "Malformed request", details: "Expected a JSON body." });
    }
    if (!body || typeof body !== "object") {
      return json(400, { error: "Malformed request", details: "Expected a JSON object." });
    }

    const admin = serviceRoleClient(supabaseUrl, serviceKey);
    switch (body.action) {
      case "add":
        return await addPerson(req, body, caller, admin);
      case "remove":
        return await removeAccess(req, body, user.id, caller, admin);
      case "restore":
        return await restoreAccess(req, body, user.id, caller, admin);
      case "set-password":
        return await setPassword(req, body, user.id, caller, admin);
      case "reset-mfa":
        return await resetMfa(req, body, user.id, caller, admin);
      case "remove-picture":
        return await removePicture(req, body, user.id, caller, admin);
      case "change-email":
        return await changeEmail(req, body, user.id, caller, admin);
      default:
        return json(400, {
          error: "Malformed request",
          details: "`action` must be add, remove, restore, set-password, reset-mfa, remove-picture or change-email.",
        });
    }
  } catch (err) {
    return serverError(req, "manage-people", err);
  }
}
