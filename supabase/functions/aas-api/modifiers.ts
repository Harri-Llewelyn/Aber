/**
 * IDTA-01002's serialization modifiers beyond `$value` (valueOnly.ts): `$metadata`, an object without
 * its values; `$reference`, a ModelReference to it; and `$path`, the idShortPaths it holds. Each is
 * the last segment of a path, as `/$value` is.
 */

import { ClientMistake, problem } from "./http.ts";

// deno-lint-ignore no-explicit-any
type Anything = any;

export const MODIFIERS = ["$value", "$metadata", "$reference", "$path"] as const;
export type Modifier = typeof MODIFIERS[number];

/** The modifier a path ends in, or null. */
export function modifierOf(path: string): Modifier | null {
  const last = path.slice(path.lastIndexOf("/") + 1);
  return (MODIFIERS as readonly string[]).includes(last) ? last as Modifier : null;
}

// $reference

/** A ModelReference with these keys, as the metamodel writes one. */
function modelReference(keys: { type: string; value: string }[]) {
  return { type: "ModelReference", keys };
}

export const shellReference = (shell: Anything) =>
  modelReference([{ type: "AssetAdministrationShell", value: String(shell.id) }]);

export const submodelReference = (submodel: Anything) => modelReference([{ type: "Submodel", value: String(submodel.id) }]);

/**
 * A ModelReference to an element: its submodel's key, then one key for each step of its path, typed by
 * the element's modelType. A list's item is keyed by its index, as AASd-128 asks.
 */
export function elementReference(submodel: Anything, steps: { element: Anything; name: string }[]) {
  return modelReference([
    { type: "Submodel", value: String(submodel.id) },
    ...steps.map((step) => ({ type: String(step.element.modelType), value: step.name })),
  ]);
}

// $metadata

/** The attributes IDTA-01002 counts as an element's value, which `$metadata` leaves out. */
const VALUE_ATTRIBUTES = [
  "value", "valueId", "statements", "globalAssetId", "specificAssetIds", "first", "second", "annotations", "min", "max",
];

export function elementMetadata(element: Anything): Record<string, unknown> {
  return Object.fromEntries(Object.entries(element ?? {}).filter(([key]) => !VALUE_ATTRIBUTES.includes(key)));
}

export function submodelMetadata(submodel: Anything): Record<string, unknown> {
  return Object.fromEntries(Object.entries(submodel ?? {}).filter(([key]) => key !== "submodelElements"));
}

// $path

/**
 * `level` as `$path` reads it: `deep`, the default, for every path below, or `core` for one level.
 * Any other value is the client's mistake.
 */
export function pathDepth(url: URL): number {
  const level = url.searchParams.get("level");
  if (level === null || level === "deep") return Infinity;
  if (level === "core") return 1;
  throw new ClientMistake("level must be one of deep, core");
}

/** The elements directly inside one, each with its path: a collection's and an entity's by idShort, a list's by index. */
function childrenOf(element: Anything, path: string): [Anything, string][] {
  switch (element?.modelType) {
    case "SubmodelElementCollection":
      return (element.value ?? []).map((child: Anything) => [child, `${path}.${child.idShort}`]);
    case "Entity":
      return (element.statements ?? []).map((child: Anything) => [child, `${path}.${child.idShort}`]);
    case "SubmodelElementList":
      return (element.value ?? []).map((item: Anything, at: number) => [item, `${path}[${at}]`]);
    default:
      return [];
  }
}

/** `path`, then the paths below it, `depth` levels down. */
function pathsFrom(element: Anything, path: string, depth: number): string[] {
  if (depth <= 0) return [path];
  return [path, ...childrenOf(element, path).flatMap(([child, below]) => pathsFrom(child, below, depth - 1))];
}

/** A submodel's idShortPaths: each element's, then its children's; at `core`, the elements' own. */
export function submodelPaths(submodel: Anything, depth: number): string[] {
  return (submodel?.submodelElements ?? []).flatMap((element: Anything) =>
    pathsFrom(element, String(element.idShort), depth - 1)
  );
}

/** The elements `$path` is served for: those that hold others. */
const HOLDERS = ["SubmodelElementCollection", "SubmodelElementList", "Entity"];

/**
 * One element's idShortPaths: its own, as the steps that reach it write it, then those below it. Only
 * an element that holds others has any below, so `$path` of any other is the client's mistake.
 */
export function elementPaths(steps: { element: Anything; name: string }[], depth: number): string[] {
  const element = steps[steps.length - 1].element;
  if (!HOLDERS.includes(element?.modelType)) {
    throw new ClientMistake("$path is served for a collection, a list or an entity, which hold other elements");
  }
  const path = steps.map((step, at) => /^\d+$/.test(step.name) && at > 0 ? `[${step.name}]` : `${at > 0 ? "." : ""}${step.name}`)
    .join("");
  return pathsFrom(element, path, depth);
}

// The routes

/** A 404 for a modifier IDTA-01002 does not define on this route, or null when it is one of `served`. */
export function refuseModifier(modifier: Modifier | null, served: Modifier[], what: string): Response | null {
  return modifier && !served.includes(modifier) ? problem(404, `No ${modifier} form of ${what} is served`, "404") : null;
}

/** A submodel in the form a modifier other than `$value` asks for. */
export function submodelAs(modifier: Modifier, submodel: Anything, url: URL): unknown {
  if (modifier === "$metadata") return submodelMetadata(submodel);
  if (modifier === "$reference") return submodelReference(submodel);
  return submodelPaths(submodel, pathDepth(url));
}

/** A submodel's elements in the form a modifier other than `$value` asks for: `$path` lists every path. */
export function elementsAs(modifier: Modifier, submodel: Anything, url: URL): unknown[] {
  const elements: Anything[] = submodel?.submodelElements ?? [];
  if (modifier === "$metadata") return elements.map(elementMetadata);
  if (modifier === "$reference") return elements.map((element) => elementReference(submodel, [{ element, name: String(element.idShort) }]));
  return submodelPaths(submodel, pathDepth(url));
}

/** The element `steps` reach, in the form a modifier other than `$value` asks for. */
export function elementAs(modifier: Modifier, submodel: Anything, steps: { element: Anything; name: string }[], url: URL): unknown {
  const element = steps[steps.length - 1].element;
  if (modifier === "$metadata") return elementMetadata(element);
  if (modifier === "$reference") return elementReference(submodel, steps);
  return elementPaths(steps, pathDepth(url));
}
