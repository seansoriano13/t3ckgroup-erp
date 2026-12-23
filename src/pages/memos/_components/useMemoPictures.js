import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { MEMO_MAX_PICTURES, memoPictureProblem } from "@/services/memoService";

const picked = (file) => ({ id: crypto.randomUUID(), file, name: file.name, preview: URL.createObjectURL(file), broken: false });
const release = (picture) => picture.preview && URL.revokeObjectURL(picture.preview);

/**
 * The pictures of the Memo being written: the ones it already has (`stored`) and the ones just picked, in the
 * order they will be read. Nothing is uploaded until the form is saved.
 */
export function useMemoPictures(stored = []) {
  const [start] = useState(() => stored.map((p) => ({ id: p.path, path: p.path, name: p.name, edit: p.edit ?? null, source: p.source ?? null, broken: false })));
  const [items, setItems] = useState(start);

  const latest = useRef(items);
  useEffect(() => {
    latest.current = items;
  }, [items]);
  useEffect(() => () => latest.current.forEach(release), []);

  /** The files a Memo can take; the others are named in a message. */
  const usable = (files) =>
    files.filter((file) => {
      const problem = memoPictureProblem(file);
      if (problem) toast.error(problem);
      return !problem;
    });

  const add = (files) => {
    const room = MEMO_MAX_PICTURES - items.length;
    const good = usable(files);
    if (good.length > room) toast.error(`A Memo can have at most ${MEMO_MAX_PICTURES} pictures.`);
    const next = good.slice(0, Math.max(0, room)).map(picked);
    if (next.length) setItems((cur) => [...cur, ...next]);
  };

  const replace = (id, files) => {
    const [file] = usable(files.slice(0, 1));
    if (!file) return;
    release(items.find((p) => p.id === id) ?? {});
    const next = picked(file);
    setItems((cur) => cur.map((p) => (p.id === id ? next : p)));
  };

  /**
   * Takes what the editor made of a picture: its new file and the edit, or a null edit for the untouched original.
   * The original is never lost: it is the picked file, or the one the Memo already keeps.
   */
  const change = (id, file, edit) => {
    const now = items.find((p) => p.id === id);
    if (!now || (!edit && !now.edit)) return;
    const original = now.original ?? (now.edit ? null : (now.file ?? null));
    const source = original ? null : (now.source ?? now.path);
    release(now);
    let next;
    if (edit) next = { ...picked(file), name: now.name, edit, original, source };
    else if (original) next = picked(original);
    else next = { id: source, path: source, name: now.name, edit: null, source: null, broken: false };
    setItems((cur) => cur.map((p) => (p.id === id ? next : p)));
  };

  const remove = (id) => {
    release(items.find((p) => p.id === id) ?? {});
    setItems((cur) => cur.filter((p) => p.id !== id));
  };

  return {
    items,
    add,
    replace,
    change,
    remove,
    reorder: setItems,
    markBroken: (id) => setItems((cur) => cur.map((p) => (p.id === id ? { ...p, broken: true } : p))),
    reset: () => {
      items.forEach(release);
      setItems(start);
    },
    changed: items.length !== start.length || items.some((p, i) => p.id !== start[i].id),
    broken: items.some((p) => p.broken),
  };
}
