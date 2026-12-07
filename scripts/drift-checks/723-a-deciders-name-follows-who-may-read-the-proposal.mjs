import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fail, pass, read, REPO, sectionOf, supabaseReadme } from './lib.mjs';

// -------------------------------------------------------------------------------------------------
// 723. display_names_for() names a proposal's decider to whoever change_proposals'
// read policy shows the proposal (0361): its proposer, or an Administrator or a Shopfloor Manager.
// The function is SECURITY DEFINER, so its arm states the policy's predicate rather than borrowing
// it. The arm is read from the last migration that declares the function, and the policy from the
// last that declares it; a policy that gained a condition and an arm that did not is a name read
// by a caller who may not read the proposal.
// -------------------------------------------------------------------------------------------------
const POLICY = 'CREATE POLICY change_proposals_select_own_or_approver ON public.change_proposals ';
const PREDICATE = "USING (((proposed_by = ( SELECT auth.uid() AS uid)) OR ( SELECT public.has_role(ARRAY['Administrator'::text, 'Shopfloor_Manager'::text]) AS has_role)));";
const ARM = "cp.decided_by = p.user_id AND (cp.proposed_by = (SELECT auth.uid()) OR (SELECT public.has_role(ARRAY['Administrator', 'Shopfloor_Manager'])))";

export default function check() {
  const dir = 'supabase/migrations';
  const files = readdirSync(join(REPO, dir)).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  let policy = null;
  let declared = null;
  for (const file of files) {
    const text = read(`${dir}/${file}`);
    const statement = text.split('\n').find((line) => line.startsWith(POLICY));
    if (statement) policy = { file, statement };
    const body = text.match(/CREATE OR REPLACE FUNCTION public\.display_names_for\([\s\S]*?\n\$\$;/)?.[0];
    if (body) declared = { file, body };
  }
  const problems723 = [];
  if (!policy) problems723.push('could not find the last declaration of change_proposals_select_own_or_approver');
  if (!declared) problems723.push('could not find a migration that declares display_names_for()');
  if (!problems723.length) {
    if (!policy.statement.includes(PREDICATE)) {
      problems723.push(`${policy.file} declares change_proposals_select_own_or_approver as something other than "the proposer, or an Administrator or a Shopfloor Manager": ${policy.statement}`);
    }
    if (!declared.body.replace(/\s+/g, ' ').includes(ARM)) {
      problems723.push(`${declared.file}'s display_names_for() does not name a proposal's decider by that policy: the proposer, or an Administrator or a Shopfloor Manager`);
    }
    const section = sectionOf(supabaseReadme(), "### A proposal's decider is named (0361)");
    if (!section.includes('change_proposals_select_own_or_approver')) {
      problems723.push("the 0361 section of supabase/README.md does not name change_proposals_select_own_or_approver");
    }
  }
  if (problems723.length) {
    fail(`display_names_for() and the proposals' read policy disagree about who reads a decider's name:\n${problems723.map((p) => `        ${p}`).join('\n')}`);
  } else {
    pass(`display_names_for()'s arm for a proposal's decider (${declared.file}) states change_proposals_select_own_or_approver (${policy.file})`);
  }
}
