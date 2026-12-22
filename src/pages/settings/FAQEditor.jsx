import { useState, useRef, useEffect } from "react";
import toast from "react-hot-toast";
import {
  Plus,
  Trash2,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Save,
  Check,
  Pencil,
  BookOpen,
  ArrowLeft,
} from "lucide-react";
import { generateId, ICON_MAP, ICON_NAMES, CATEGORY_COLORS } from "./faqData";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

// ─── Role definitions ─────────────────────────────────────────────────────────
const ROLES = [
  { key: "employee",    label: "Standard Employee", short: "Employee",  color: "#2eaadc" },
  { key: "head",        label: "Head / Manager",     short: "Head",       color: "#0f7b6c" },
  { key: "hr",          label: "HR",                 short: "HR",         color: "#9065b0" },
  { key: "super_admin", label: "Super Admin",         short: "Super Admin",color: "#d9730d" },
];
import { loadFAQFromDB, saveFAQToDB } from "../../services/faqService";
import PageShell from "../../components/ui/PageShell";
import { confirmDeleteToast } from "../../components/ui/CustomToast";
import { Navigate } from "react-router";
import { useAuth } from "../../context/AuthContext";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { canEditFAQ } from "../../utils/faqAccess";
import { Input } from "@/components/ui/input";

import { Textarea } from "@/components/ui/textarea";
import { FieldBox } from "@/components/ui/FieldBox";
import { CAPTION_BASE } from "@/lib/captionStyle";
// ─── Tiny auto-resize textarea ────────────────────────────────────────────────
function AutoTextarea({ value, onChange, placeholder, className }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.style.height = "auto";
      ref.current.style.height = ref.current.scrollHeight + "px";
    }
  }, [value]);
  return (
    <Textarea variant="bare"
      ref={ref}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      rows={1}
      className={`resize-none overflow-hidden ${className}`}
    />
  );
}

// ─── Category sidebar item ─────────────────────────────────────────────────────
function CategoryItem({ cat, isActive, onClick, onDelete, onLabelChange }) {
  const Icon = ICON_MAP[cat.icon] ?? BookOpen;
  const [editingLabel, setEditingLabel] = useState(false);
  const [draft, setDraft] = useState(cat.label);
  const inputRef = useRef(null);

  useEffect(() => {
    if (editingLabel && inputRef.current) inputRef.current.focus();
  }, [editingLabel]);

  const commit = () => {
    if (draft.trim()) onLabelChange(draft.trim());
    else setDraft(cat.label);
    setEditingLabel(false);
  };

  return (
    <div
      tabIndex={0}
      aria-current={isActive ? "true" : undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
          e.preventDefault();
          onClick();
        }
      }}
      className={`group flex items-center gap-2.5 px-3 py-2 rounded-lg cursor-pointer transition-[color,background-color,border-color,box-shadow,opacity] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-10 max-md:shrink-0 max-md:border max-md:border-border ${
        isActive
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
      }`}
    >
      <span
        style={{ color: isActive ? cat.color : undefined }}
        className="shrink-0"
      >
        <Icon size={15} strokeWidth={isActive ? 2.5 : 2} />
      </span>

      {editingLabel ? (
        <Input
          ref={inputRef}
          value={draft}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setDraft(cat.label);
              setEditingLabel(false);
            }
          }}
          containerClassName="flex-1 max-md:w-40 max-md:flex-none" className="border-0 bg-transparent rounded-none px-0 py-0 shadow-none focus-visible:ring-0 h-auto bg-transparent text-sm font-medium outline-none border-b border-primary"
        />
      ) : (
        <span className="flex-1 text-sm font-medium truncate max-md:max-w-48">{cat.label}</span>
      )}

      {/* Touch has no hover: on a phone only the chosen chip shows its actions. */}
      <div
        className={`flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity ${
          isActive ? "max-md:opacity-100" : "max-md:hidden"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setEditingLabel(true)}
          className="h-5 w-5 rounded text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground"
          title="Rename"
          aria-label="Rename"
        >
          <Pencil size={10} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={onDelete}
          className="h-5 w-5 rounded text-muted-foreground hover:bg-red-100 hover:text-red-500"
          title="Delete category"
          aria-label="Delete category"
        >
          <Trash2 size={10} />
        </Button>
      </div>
    </div>
  );
}

// ─── Single editable Q&A row (with role tabs) ────────────────────────────────
function FAQItemEditor({ item, onUpdate, onDelete }) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("all");

  const roleAnswers = item.roleAnswers ?? {};

  // true = role uses the shared answer
  const isShared = (roleKey) => roleAnswers[roleKey] == null;

  const setRoleAnswer = (roleKey, value) =>
    onUpdate({ ...item, roleAnswers: { ...roleAnswers, [roleKey]: value } });

  const toggleShared = (roleKey) => {
    if (isShared(roleKey)) {
      // switch to custom — seed with current shared answer
      setRoleAnswer(roleKey, item.a ?? "");
    } else {
      // switch to shared — clear custom
      setRoleAnswer(roleKey, null);
    }
  };

  // count how many roles have custom answers
  const customCount = ROLES.filter((r) => !isShared(r.key)).length;

  return (
    <div className="border border-border rounded-xl overflow-hidden bg-card group/item transition-[color,background-color,border-color,box-shadow,opacity] hover:shadow-sm">
      {/* Question row */}
      <div className="flex items-start gap-2 px-4 py-3">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setIsOpen((p) => !p)}
          className="mt-0.5 h-auto w-auto shrink-0 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
          aria-label={isOpen ? "Collapse question" : "Expand question"}
        >
          {isOpen ? <ChevronDown size={15} strokeWidth={2.5} /> : <ChevronRight size={15} strokeWidth={2.5} />}
        </Button>

        <div className="flex-1">
          <AutoTextarea
            value={item.q}
            onChange={(e) => onUpdate({ ...item, q: e.target.value })}
            placeholder="Question…"
            className="w-full text-sm font-semibold text-foreground bg-transparent outline-none rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 placeholder:text-muted-foreground/50 leading-snug"
          />
        </div>

        {/* Role customization badge */}
        {customCount > 0 && (
          <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-primary/10 text-primary">
            {customCount} role{customCount !== 1 ? "s" : ""} custom
          </span>
        )}

        <Button
          variant="ghost"
          size="icon"
          onClick={onDelete}
          className="relative h-6 w-6 shrink-0 rounded max-md:after:absolute max-md:after:-inset-2 text-muted-foreground/40 opacity-0 hover:bg-red-50 hover:text-red-500 group-hover/item:opacity-100 max-md:opacity-100"
          title="Delete question"
          aria-label="Delete question"
        >
          <Trash2 size={13} />
        </Button>
      </div>

      {/* Expanded answer editor */}
      {isOpen && (
        <div className="border-t border-border/50 animate-content-in">
          {/* Role tab bar */}
          <div className="flex flex-wrap items-center gap-0 px-4 pt-3 pb-0 border-b border-border/40">
            {/* All Roles tab */}
            <Button
              variant="ghost"
              onClick={() => setActiveTab("all")}
              className={`h-auto rounded-t-lg rounded-b-none border-b-2 -mb-px px-3 py-1.5 text-xs font-semibold hover:bg-transparent ${
                activeTab === "all"
                  ? "border-primary text-primary bg-primary/5 hover:bg-primary/5"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              All Roles
            </Button>
            {ROLES.map((role) => {
              const custom = !isShared(role.key);
              return (
                <Button
                  key={role.key}
                  variant="ghost"
                  onClick={() => setActiveTab(role.key)}
                  className={`relative h-auto gap-1 rounded-t-lg rounded-b-none border-b-2 -mb-px px-3 py-1.5 text-xs font-semibold hover:bg-transparent ${
                    activeTab === role.key
                      ? "border-primary text-primary bg-primary/5 hover:bg-primary/5"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {role.short}
                  {custom && (
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: role.color }}
                    />
                  )}
                </Button>
              );
            })}
          </div>

          {/* Tab content */}
          <div className="px-4 pt-3 pb-4 md:pl-10">
            {activeTab === "all" ? (
              <>
                <p className="text-label font-semibold text-muted-foreground uppercase tracking-widest mb-2">
                  Shared answer (shown to all roles without a custom answer)
                </p>
                <AutoTextarea
                  value={item.a}
                  onChange={(e) => onUpdate({ ...item, a: e.target.value })}
                  placeholder="Default answer for all roles… (use new lines for bullet lists)"
                  className="w-full text-sm text-muted-foreground bg-transparent outline-none rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 placeholder:text-muted-foreground/40 leading-relaxed min-h-[60px]"
                />
              </>
            ) : (() => {
              const role = ROLES.find((r) => r.key === activeTab);
              const shared = isShared(activeTab);
              return (
                <>
                  {/* Share toggle */}
                  <FieldBox label={<><Switch
                      size="sm"
                      checked={!shared}
                      onCheckedChange={() => toggleShared(activeTab)}
                      aria-label={"Custom answer for " + role.label}
                    />
                    <span className="text-xs font-medium text-muted-foreground group-hover/toggle:text-foreground transition-colors">
                      {shared ? "Using shared answer" : "Custom answer for " + role.label}
                    </span></>} className="gap-2 mb-3 cursor-pointer group/toggle" />

                  {shared ? (
                    /* Preview of shared answer */
                    <div className="bg-muted/40 rounded-lg px-3 py-2.5 border border-border/50">
                      <p className="text-label text-muted-foreground/60 uppercase tracking-widest font-semibold mb-1">Shared preview</p>
                      <p className="text-sm text-muted-foreground/60 leading-relaxed italic">
                        {item.a || "(No shared answer written yet — edit the All Roles tab)"}
                      </p>
                    </div>
                  ) : (
                    /* Custom answer textarea */
                    <AutoTextarea
                      value={roleAnswers[activeTab] ?? ""}
                      onChange={(e) => setRoleAnswer(activeTab, e.target.value)}
                      placeholder={`Custom answer for ${role.label}…`}
                      className="w-full text-sm text-muted-foreground bg-transparent outline-none rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 placeholder:text-muted-foreground/40 leading-relaxed min-h-[60px]"
                    />
                  )}
                </>
              );
            })()}
            <p className="text-[10px] text-muted-foreground/40 mt-2">
              Tip: Use new lines ( ↵ ) to create bullet list items in the answer.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Category color + icon picker ─────────────────────────────────────────────
function CategoryStylePicker({ cat, onChange }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <Button
        variant="outline"
        onClick={() => setOpen((p) => !p)}
        className="h-auto gap-1.5 rounded-lg bg-card px-2.5 py-1.5 text-xs text-muted-foreground"
        title="Change icon / color"
      >
        <span style={{ color: cat.color }}>
          {(() => {
            const Icon = ICON_MAP[cat.icon] ?? BookOpen;
            return <Icon size={13} />;
          })()}
        </span>
        <span>Style</span>
        <ChevronDown size={11} />
      </Button>

      {open && (
        <div className="absolute top-full right-0 md:right-auto md:left-0 mt-2 z-popover bg-card border border-border rounded-xl shadow-xl p-3 w-56 animate-slide-down">
          <p className={`${CAPTION_BASE} tracking-widest text-muted-foreground mb-2`}>
            Icon
          </p>
          <div className="grid grid-cols-4 gap-1.5 mb-3">
            {ICON_NAMES.map((name) => {
              const Icon = ICON_MAP[name];
              return (
                <Button
                  key={name}
                  variant="ghost"
                  size="icon"
                  onClick={() => onChange({ ...cat, icon: name })}
                  className={`h-8 rounded-lg border ${cat.icon === name ? "border-primary bg-primary/10 text-primary hover:bg-primary/10" : "border-transparent text-muted-foreground"}`}
                  title={name}
                  aria-label={name}
                >
                  <Icon size={14} />
                </Button>
              );
            })}
          </div>

          <p className={`${CAPTION_BASE} tracking-widest text-muted-foreground mb-2`}>
            Color
          </p>
          <div className="flex flex-wrap gap-1.5">
            {CATEGORY_COLORS.map((c) => (
              <Button
                key={c}
                variant="ghost"
                size="icon"
                onClick={() => onChange({ ...cat, color: c })}
                style={{ backgroundColor: c }}
                aria-label={c}
                className={`h-6 w-6 rounded-full border-2 hover:opacity-90 ${cat.color === c ? "border-foreground scale-110" : "border-transparent hover:scale-105"}`}
              />
            ))}
          </div>

          <Button
            variant="ghost"
            onClick={() => setOpen(false)}
            className="mt-3 h-auto w-full justify-center text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
          >
            Done
          </Button>
        </div>
      )}
    </div>
  );
}

// ─── Main FAQEditor page ───────────────────────────────────────────────────────
export default function FAQEditorPage() {
  const { user } = useAuth();
  const [categories, setCategories] = useState([]);
  const [activeCatId, setActiveCatId] = useState(null);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // JSON of the last loaded / saved categories; edits are "unsaved" when they differ.
  const [baseline, setBaseline] = useState(null);
  // A failed read shows no editor: an empty one saved would wipe the whole FAQ.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  // Load FAQ data from Supabase on mount, and again on Try again
  useEffect(() => {
    let cancelled = false;
    loadFAQFromDB()
      .then((fresh) => {
        if (cancelled) return;
        setCategories(fresh);
        setBaseline(JSON.stringify(fresh));
        setActiveCatId(fresh[0]?.id ?? null);
        setLoadFailed(false);
      })
      .catch((err) => {
        console.error("[FAQEditor] load error:", err);
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  const retryLoad = () => {
    setLoading(true);
    setLoadAttempt((n) => n + 1);
  };

  const activeCat = categories.find((c) => c.id === activeCatId);

  // ── Category operations ────────────────────────────────────────────────────
  const addCategory = () => {
    const id = `cat-${generateId()}`;
    const newCat = {
      id,
      label: "New Category",
      icon: "BookOpen",
      color: CATEGORY_COLORS[categories.length % CATEGORY_COLORS.length],
      items: [],
    };
    const updated = [...categories, newCat];
    setCategories(updated);
    setActiveCatId(id);
  };

  const deleteCategory = (id) => {
    const updated = categories.filter((c) => c.id !== id);
    setCategories(updated);
    if (activeCatId === id) setActiveCatId(updated[0]?.id ?? null);
  };

  const updateCategory = (updated) => {
    setCategories((prev) =>
      prev.map((c) => (c.id === updated.id ? updated : c)),
    );
  };

  const updateCategoryLabel = (id, label) => {
    setCategories((prev) =>
      prev.map((c) => (c.id === id ? { ...c, label } : c)),
    );
  };

  // ── Item operations ────────────────────────────────────────────────────────
  const addItem = () => {
    const newItem = { id: `item-${generateId()}`, q: "", a: "", roleAnswers: {} };
    setCategories((prev) =>
      prev.map((c) =>
        c.id === activeCatId ? { ...c, items: [...c.items, newItem] } : c,
      ),
    );
  };

  const updateItem = (itemId, updated) => {
    setCategories((prev) =>
      prev.map((c) =>
        c.id === activeCatId
          ? { ...c, items: c.items.map((i) => (i.id === itemId ? updated : i)) }
          : c,
      ),
    );
  };

  const deleteItem = (itemId) => {
    setCategories((prev) =>
      prev.map((c) =>
        c.id === activeCatId
          ? { ...c, items: c.items.filter((i) => i.id !== itemId) }
          : c,
      ),
    );
  };

  // ── Persist ────────────────────────────────────────────────────────────────
  const handleSave = async () => {
    try {
      setSaving(true);
      await saveFAQToDB(categories);
      setBaseline(JSON.stringify(categories));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      toast.error("Failed to save FAQs");
      console.error("[FAQEditor] save error:", err);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    confirmDeleteToast(
      "Clear all FAQs?",
      "Every category and question is removed. This cannot be undone.",
      doReset,
    );
  };

  const doReset = async () => {
    try {
      await saveFAQToDB([]);
      setBaseline("[]");
      setCategories([]);
      setActiveCatId(null);
    } catch (err) {
      toast.error("Failed to reset FAQs");
      console.error("[FAQEditor] reset error:", err);
    }
  };

  useUnsavedGuard(baseline !== null && !saving && JSON.stringify(categories) !== baseline);

  const totalItems = categories.reduce((acc, c) => acc + c.items.length, 0);

  if (!canEditFAQ(user)) {
    return <Navigate to="/settings" replace />;
  }

  return (
    <PageShell
      title="FAQ Editor"
      description={`${categories.length} categories · ${totalItems} questions`}
      action={
        <>
          {/* Reset */}
          <Button
            variant="outline"
            onClick={handleReset}
            disabled={loading || loadFailed}
            className="h-auto gap-1.5 rounded-lg border-border bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <RotateCcw size={12} />
            Clear all
          </Button>

          {/* Save */}
          <Button
            onClick={handleSave}
            disabled={saving || loading || loadFailed}
            className={`h-auto gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-60 ${
              saved
                ? "bg-green-100 text-green-700 border border-green-300 hover:bg-green-100"
                : "hover:opacity-90"
            }`}
          >
            {saved ? (
              <Check size={12} />
            ) : saving ? (
              <div className="w-3 h-3 border border-primary-foreground/50 border-t-primary-foreground rounded-full animate-spin" />
            ) : (
              <Save size={12} />
            )}
            {saved ? "Saved!" : saving ? "Saving…" : "Save changes"}
          </Button>
        </>
      }
    >
      {/* Loading */}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-24 text-muted-foreground">
          <div className="w-7 h-7 border-2 border-border border-t-primary rounded-full animate-spin mb-3" />
          <p className="text-sm">Loading FAQ content…</p>
        </div>
      ) : loadFailed ? (
        <div role="alert" className="flex flex-col items-center justify-center gap-3 py-24 text-center text-muted-foreground">
          <p className="text-sm">The FAQ couldn&apos;t be loaded, so it can&apos;t be edited right now.</p>
          <Button variant="outline" onClick={retryLoad} className="h-auto rounded-lg px-3 py-1.5 text-xs font-medium">
            Try again
          </Button>
        </div>
      ) : (
        /* Editor body */
        <div
          className="bg-card border border-border rounded-2xl shadow-sm overflow-hidden flex flex-col md:flex-row"
          style={{ minHeight: "70svh" }}
        >
          {/* Sidebar */}
          <div className="shrink-0 border-b border-border bg-muted/10 flex flex-col overflow-hidden md:w-56 md:border-b-0 md:border-r">
            <div className="px-3 pt-4 pb-2">
              <p className="text-label font-black uppercase tracking-[0.18em] text-muted-foreground px-1 mb-2">
                Categories
              </p>
            </div>

            <div className="flex gap-1.5 overflow-x-auto scrollbar-thin px-3 pb-3 md:block md:flex-1 md:space-y-0.5 md:overflow-x-hidden md:overflow-y-auto">
              {categories.map((cat) => (
                <CategoryItem
                  key={cat.id}
                  cat={cat}
                  isActive={cat.id === activeCatId}
                  onClick={() => setActiveCatId(cat.id)}
                  onDelete={() => deleteCategory(cat.id)}
                  onLabelChange={(label) => updateCategoryLabel(cat.id, label)}
                />
              ))}
            </div>

            {/* Add category */}
            <div className="p-3 border-t border-border">
              <Button
                variant="outline"
                onClick={addCategory}
                className="h-auto w-full gap-1.5 rounded-lg border-dashed px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <Plus size={12} />
                Add category
              </Button>
            </div>
          </div>

          {/* Main editing area */}
          <div className="min-w-0 grow overflow-y-auto scrollbar-thin md:flex-1">
            {!activeCat ? (
              <div className="flex flex-col items-center justify-center h-full text-center text-muted-foreground py-24">
                <BookOpen size={32} className="mb-3 opacity-30" />
                <p className="text-sm font-medium">
                  Select or create a category
                </p>
              </div>
            ) : (
              <div className="max-w-3xl mx-auto px-2 py-6 md:px-8 md:py-8">
                {/* Category header */}
                <div className="flex items-start justify-between gap-4 mb-8">
                  <div className="flex items-center gap-3">
                    <span style={{ color: activeCat.color }}>
                      {(() => {
                        const Icon = ICON_MAP[activeCat.icon] ?? BookOpen;
                        return <Icon size={24} strokeWidth={1.8} />;
                      })()}
                    </span>
                    <div>
                      <h2 className="text-xl font-bold text-foreground">
                        {activeCat.label}
                      </h2>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {activeCat.items.length} question
                        {activeCat.items.length !== 1 ? "s" : ""}
                        {" · "}
                        <span className="text-muted-foreground/60">
                          Click a question row to expand and edit its answer
                        </span>
                      </p>
                    </div>
                  </div>

                  <CategoryStylePicker
                    cat={activeCat}
                    onChange={updateCategory}
                  />
                </div>

                {/* Divider */}
                <div className="border-b border-border mb-6" />

                {/* Items */}
                <div className="space-y-2.5">
                  {activeCat.items.length === 0 && (
                    <div className="text-center py-10 text-muted-foreground/50 text-sm border border-dashed border-border rounded-xl">
                      No questions yet. Add your first one below.
                    </div>
                  )}

                  {activeCat.items.map((item, idx) => (
                    <FAQItemEditor
                      key={item.id}
                      item={item}
                      index={idx}
                      onUpdate={(updated) => updateItem(item.id, updated)}
                      onDelete={() => deleteItem(item.id)}
                    />
                  ))}
                </div>

                {/* Add item */}
                <Button
                  variant="outline"
                  onClick={addItem}
                  className="mt-4 h-auto w-full gap-2 rounded-xl border-dashed px-4 py-3 text-sm font-medium text-muted-foreground hover:text-foreground"
                >
                  <Plus size={15} />
                  Add question
                </Button>

                <div className="h-16" />
              </div>
            )}
          </div>
        </div>
      )}
    </PageShell>
  );
}
