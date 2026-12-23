/**
 * The Dashboard's title and line, by whose tasks its figures count. HR's figures are the whole company's,
 * also when HR is a head as well; a head's are their team's. A Super Admin who is neither sees their own
 * task figures above everyone's pipeline. Everyone else sees only their own.
 */
export function dashboardHeading(user) {
  const isHr = user?.is_hr || user?.isHr;
  const isHead = user?.is_head || user?.isHead;
  const isSuperAdmin = user?.is_super_admin || user?.isSuperAdmin;

  if (isHr) return { title: "Accomplishment Report", description: "How the whole company's tasks stand" };
  if (isHead) return { title: "Accomplishment Report", description: "How your team's tasks stand" };
  if (isSuperAdmin) return { title: "Accomplishment Report", description: "Your own tasks, then how everyone's stand" };
  return { title: "Private Workflow", description: "Your own tasks and deals" };
}
