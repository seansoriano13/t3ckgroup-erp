import { Briefcase, Bug, Clock, Landmark, ListCheck, Shield, ShoppingBag, ShoppingCart, SprayCan, Truck, Users, Workflow } from "lucide-react";

import { ACCESS_SWITCHES } from "../../constants/accessSwitches";

/** How each starting group reads on a card. A group made on screen shows its description, else its rights. */
export const STARTING_GROUPS = {
  hr: { icon: Users, description: "Access to employee & category management", tint: "bg-blue-3 text-blue-10" },
  super_admin: { icon: Shield, description: "Full global system control", tint: "bg-violet-3 text-violet-10" },
  leave_management: { icon: Clock, description: "Approve & reject leave, offset and overtime applications", tint: "bg-orange-3 text-orange-10" },
  flow_editor: { icon: Workflow, description: "Edit and publish the Flow Canvas", tint: "bg-violet-3 text-violet-10" },
  sales: { icon: Briefcase, description: "Access to the SOR Register", tint: "bg-green-3 text-green-10" },
  retail: { icon: ShoppingBag, description: "See the Retail report: marketplace orders and their income.", tint: "bg-green-3 text-green-10" },
  bug_reports: { icon: Bug, description: "Read every Bug Report and tick it Resolved", tint: "bg-red-3 text-red-10" },
  purchasing: { icon: ShoppingCart, description: "Take and buy Purchase Requests", tint: "bg-amber-3 text-amber-10" },
  finance: { icon: Landmark, description: "Read every IPAS, record payments and charges, see bank details", tint: "bg-blue-3 text-blue-10" },
  logistics: { icon: Truck, description: "Read every IPAS, set its status and Direct delivery (no bank details)", tint: "bg-green-3 text-green-10" },
  task_flow: { icon: ListCheck, description: "Enable task logging and monitoring", tint: "bg-fuchsia-100 text-fuchsia-600" },
  facilities: { icon: SprayCan, description: "Tick areas clean on the Facilities page", tint: "bg-green-3 text-green-10" },
};

/** The order the cards are listed in; groups made on screen follow, by name. */
const ORDER = Object.keys(STARTING_GROUPS);
export const inCardOrder = (groups) => {
  const at = (g) => (ORDER.indexOf(g.key) + 1 || ORDER.length + 1);
  return [...groups].sort((a, b) => at(a) - at(b) || a.name.localeCompare(b.name));
};

export const levelLabel = (level) => (level === "view" ? "View only" : "Full access");

const rightsSummary = (group) =>
  group.rights.map((r) => (r.level === "view" ? `${r.label} (View only)` : r.label)).join(", ") || "Gives nothing yet.";

/** A group's line on its card. A starting group's own words hold only while it gives just its own right. */
export function cardText(group) {
  if (group.description) return group.description;
  const [only, ...more] = group.rights;
  const asStarted = more.length === 0 && only?.key === group.key && only?.level === "full";
  return (asStarted && STARTING_GROUPS[group.key]?.description) || rightsSummary(group);
}

/** The groups nobody may remove, each always giving its own right: nobody can be locked out. */
export const PROTECTED_GROUPS = ["super_admin", "hr"];

/** The old switches these groups would fill (Full access only), for reading what they would open. */
export function switchesFromGroups(groups) {
  const full = new Set(groups.flatMap((g) => g.rights.filter((r) => r.level === "full").map((r) => r.key)));
  return Object.fromEntries(
    Object.entries(ACCESS_SWITCHES).flatMap(([right, { column, field }]) => [column, field].map((name) => [name, full.has(right)])),
  );
}

/** What a person holds: each right once, at its highest level, with the groups that give it. */
export function heldRights(groups) {
  const held = new Map();
  for (const group of groups) {
    for (const { key, label, level } of group.rights) {
      const entry = held.get(key) ?? { key, label, level: "view", from: [] };
      if (level === "full") entry.level = "full";
      entry.from.push(group.name);
      held.set(key, entry);
    }
  }
  return [...held.values()].sort((a, b) => a.label.localeCompare(b.label));
}
