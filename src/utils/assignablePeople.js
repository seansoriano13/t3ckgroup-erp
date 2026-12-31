/**
 * Who can be given work: everyone who still works here, Super Admins included.
 *
 * Every list a person picks from to give, rate or find work asks here: Log Task, the Tasks page's person filter,
 * Group Tasks (members and evaluator), Group Task templates and Stage Actions. A screen that needs fewer people
 * (one department, people not on the task yet) narrows this list; it never drops someone for being a Super Admin.
 * src/test/scripts/assignablePeople.test.js fails when a file does.
 *
 * Reports are another matter: What to chase and the pipeline leave out tasks that Super Admins log, on purpose.
 */
const isAssignable = (person) => !!person && !person.is_deleted && !person.isDeleted;

export const assignablePeople = (people) => (people || []).filter(isAssignable);

/** The same people as picker options, by name. */
export const assignableOptions = (people) =>
  assignablePeople(people)
    .map((p) => ({ value: p.id, label: p.name, department: p.department }))
    .sort((a, b) => a.label.localeCompare(b.label));
