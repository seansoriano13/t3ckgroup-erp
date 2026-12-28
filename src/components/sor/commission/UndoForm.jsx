import ReasonForm from "./ReasonForm";

/** Asks why something ticked or recorded is undone. The reason stays on record. */
export default function UndoForm({ label, onUndo, ...form }) {
  return <ReasonForm label={`Undo ${label}`} placeholder="Why is this being undone?" onSave={onUndo} {...form} />;
}
